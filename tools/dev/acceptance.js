"use strict";

// G0-03 固定验收脚本：把三条核心闭环映射到现有运行时门禁。
// 能自动化的项跑真实门禁；必须人工观察的项在报告里标 manual，不伪装成 PASS。
// 用法：
//   pnpm acceptance            # 跑自动化子集并写报告
//   pnpm acceptance --dry-run  # 只列出验收项与将跑的门禁

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..");
const GATE_RUNNER = path.join(ROOT, "apps", "desktop", "scripts", "gate.mjs");
const APP = path.join(ROOT, "小羯桌宠.app", "Contents", "MacOS", "Electron");

// 固定验收项。auto 里的每个门禁都要 PASS 才算通过；manual 必须由人记录。
const ACCEPTANCE_ITEMS = [
  { group: "A", id: "A1", title: "朝向/位移/落地/状态恢复", auto: ["motion-visual", "feel", "locomotion", "interactions", "viewport"] },
  { group: "A", id: "A2", title: "快速连点/拖出屏幕/丢 mouseup/右键不误触", auto: ["interactions"] },
  { group: "A", id: "A3", title: "切场景、开免打扰、聊天期间自主行为抑制", auto: ["scene", "drives", "chat", "loop"] },
  { group: "A", id: "A4", title: "连续 3 轮人工脚本无状态异常", manual: "连续执行 3 轮 A1-A3，记录朝向/残影/坐标/卡死偏差" },
  { group: "B", id: "B1", title: "无时间→记录、有时间→提醒、无人接单宿主兜底", auto: ["assistant"] },
  { group: "B", id: "B2", title: "重启后记录与提醒仍在", manual: "创建记录与提醒后重启应用，核对分组、到点与完成状态" },
  { group: "B", id: "B3", title: "到点只提示一次、免打扰按策略降级", auto: ["assistant", "drives", "loop"] },
  { group: "B", id: "B4", title: "插件停用/模型不可达时本地提醒仍可用", auto: ["assistant"] },
  { group: "B", id: "B5", title: "空列表/长文本/重复提醒/跨午夜/系统唤醒", manual: "逐项构造边界数据并记录行为" },
  { group: "C", id: "C1", title: "单会话、工具、服务不可用、非本机地址拒绝", auto: ["chat"] },
  { group: "C", id: "C2", title: "两轮场景上下文与人格质量", manual: "运行 pnpm ai:eval（需本机 Ollama），人工评审 20 案例" },
  { group: "C", id: "C3", title: "重置清空会话、聊天原文不进遥测", auto: ["chat", "telemetry"] },
  { group: "C", id: "C4", title: "关闭面板后自主行为恢复安静", manual: "聊天后关闭面板，观察 10 分钟主动漫游与气泡恢复" },
];

function uniqueGates(items = ACCEPTANCE_ITEMS) {
  const out = [];
  for (const item of items) {
    for (const gate of item.auto || []) {
      if (!out.includes(gate)) out.push(gate);
    }
  }
  return out;
}

function summarize(items, gateResults) {
  const byGate = new Map(gateResults.map((row) => [row.gate, row]));
  let passed = 0;
  let failed = 0;
  let manual = 0;
  const rows = items.map((item) => {
    if (item.manual) {
      manual += 1;
      return { id: item.id, group: item.group, title: item.title, status: "manual", hint: item.manual };
    }
    const gates = (item.auto || []).map((name) => byGate.get(name));
    const ok = gates.every((row) => row && row.pass);
    if (ok) passed += 1;
    else failed += 1;
    return {
      id: item.id,
      group: item.group,
      title: item.title,
      status: ok ? "pass" : "fail",
      gates: gates.map((row) => ({
        gate: row ? row.gate : "missing",
        pass: !!(row && row.pass),
        ms: row ? row.ms : null,
      })),
    };
  });
  return { auto: passed + failed, passed, failed, manual, rows };
}

function arg(name, fallback) {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

function appInfo() {
  const file = path.join(ROOT, "小羯桌宠.app", "Contents", "Resources", "BUILD_INFO.json");
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function main() {
  const dryRun = process.argv.includes("--dry-run");
  const out = path.resolve(arg("out", path.join(ROOT, "work", "debug", "acceptance", "g0-acceptance.json")));
  const gates = uniqueGates();

  if (dryRun) {
    console.log("[acceptance] 验收项：");
    for (const item of ACCEPTANCE_ITEMS) {
      const how = item.manual ? `manual（${item.manual}）` : `auto（${item.auto.join(", ")}）`;
      console.log(`  ${item.group}-${item.id} ${item.title} · ${how}`);
    }
    console.log(`[acceptance] 将运行门禁：${gates.join(", ")}`);
    return;
  }

  if (!fs.existsSync(APP)) {
    console.error("[acceptance] 缺少已构建的小羯桌宠.app，请先运行 pnpm app:build");
    process.exitCode = 2;
    return;
  }

  const startedAt = new Date().toISOString();
  const gateResults = [];
  for (const gate of gates) {
    console.log(`[acceptance] gate ${gate} ...`);
    const started = Date.now();
    const result = spawnSync(process.execPath, [GATE_RUNNER, gate], {
      cwd: ROOT,
      env: { ...process.env, GATE_PAUSE_MS: "600" },
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 240000,
      killSignal: "SIGKILL",
    });
    const output = `${result.stdout || ""}\n${result.stderr || ""}`;
    const row = {
      gate,
      status: result.status,
      signal: result.signal,
      ms: Date.now() - started,
      pass: result.status === 0 && !/\bFAIL\b/.test(output),
      tail: output.trim().split("\n").slice(-10).join("\n"),
    };
    gateResults.push(row);
    console.log(`[acceptance] gate ${gate} ${row.pass ? "PASS" : "FAIL"} ${row.ms}ms`);
    if (!row.pass) break; // 失败即停，后续项在汇总里记为 fail
  }

  const summary = summarize(ACCEPTANCE_ITEMS, gateResults);
  const report = {
    version: 1,
    startedAt,
    endedAt: new Date().toISOString(),
    app: appInfo(),
    requestedGates: gates,
    gates: gateResults,
    summary,
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2));

  console.log(`[acceptance] auto=${summary.auto} pass=${summary.passed} fail=${summary.failed} manual=${summary.manual}`);
  for (const row of summary.rows) {
    if (row.status === "manual") console.log(`[acceptance] MANUAL ${row.group}-${row.id} ${row.title} · ${row.hint}`);
  }
  console.log(out);
  process.exitCode = summary.failed ? 1 : 0;
}

if (require.main === module) main();

module.exports = { ACCEPTANCE_ITEMS, uniqueGates, summarize };
