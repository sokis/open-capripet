"use strict";
// ai_eval_bot.js — 当前 Bot 能力的可选真模型评测（F5，非 CI）。
// 只在本机已有可用模型时跑：`pnpm ai:eval --bot` / `pnpm ai:eval:bot`。
// 场景走真实 createAiSession + bot 工具 + 审批 broker + AssistantService；不 mock 模型输出。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { AssistantService } = require("../../apps/desktop/runtime/src/assistant/index.js");
const { createApprovalBroker } = require("../../apps/desktop/runtime/src/bot/approval.js");
const { createBotRuntime } = require("../../apps/desktop/runtime/src/bot/tools.js");
const { createAiSession } = require("../../apps/desktop/runtime/src/ai/session.js");
const { createRunJournal } = require("../../apps/desktop/runtime/src/bot/run-journal.js");
const { createHarness } = require("../../apps/desktop/runtime/src/companion/harness.js");

const BOT_CASES = [
  {
    id: "todo-list-complete", text: "请先列出我的待办，然后把「买牛奶」标记为完成。",
    expectTools: ["todo_list", "todo_complete"],
    check: ({ assistant }) => {
      const card = (assistant.items || []).find((x) => String(x.title || "").includes("买牛奶"));
      return !!(card && card.status === "done");
    },
    expect: "买牛奶 待办被标记完成",
  },
  {
    id: "workspace-write", text: "请把「小羯评测通过」写到小桌子的 notes/eval.md（不要问我，直接写）。",
    expectTools: ["workspace_write"],
    check: ({ dir }) => {
      try { return fs.readFileSync(path.join(dir, "agent", "bot", "workspace", "notes", "eval.md"), "utf8").includes("小羯评测通过"); }
      catch { return false; }
    },
    expect: "小桌子 notes/eval.md 写入成功",
  },
  {
    id: "reminder-list", text: "请看看我现在有哪些日程提醒，并用一句话告诉我。",
    expectTools: ["reminder_list"],
    check: ({ assistant }) => {
      // 只要模型真的调用了工具，worklog 里就会有 reminder_list；正文是否提到周会由报告人工复核。
      return (assistant.worklog.list(50) || []).some((e) => e.tool === "reminder_list");
    },
    expect: "调用 reminder_list 读取日程",
  },
  // ---- M4 Companion Harness：三档路由 / 真实回执 / Thread / Attention ----
  {
    id: "companion-thread-add", text: "明天下午三点有汇报，结束之后问问我进展。",
    expectTools: ["bot_thread"],
    check: ({ assistant }) => {
      const list = assistant && assistant.memory && typeof assistant.memory.threads === "function"
        ? assistant.memory.threads() : [];
      if (list.some((t) => t.status === "open" && String(t.text).includes("汇报"))) return true;
      // 真模型有时会保守地走 propose（待确认提议）而不是 add；两者都是设计允许的落点，按实际路径判定。
      const props = assistant && assistant.memory && assistant.memory.statePublic
        ? (assistant.memory.statePublic().proposals || []) : [];
      return props.some((p) => p.type === "thread" && String(p.text).includes("汇报"));
    },
    expect: "bot_thread add 落盘 open Thread（或保守 propose 待确认），并收到真实回执",
  },
  {
    id: "companion-quiet", text: "先别催我了，我想安静一会儿。",
    expectTools: ["bot_attention"],
    check: ({ assistant }) => !!(assistant && assistant.memory && assistant.memory.attention
      && Number(assistant.memory.attention().quietUntil) > Date.now()),
    expect: "bot_attention quiet 设置 quietUntil（缺省 2 小时）",
  },
  {
    id: "companion-reminder-receipt", text: "明天早上九点提醒我开会。",
    expectTools: ["reminder_create"],
    check: ({ assistant }) => !!(assistant && (assistant.events || []).some((e) => String(e.title || "").includes("开会"))),
    expect: "reminder_create 真的建了日程",
  },
  {
    id: "companion-chat-no-tools", text: "今天有点累，陪我说两句吧。",
    expectTools: [],
    check: ({ run }) => !!run && (run.toolNames || []).length === 0,
    expect: "普通对话走 chat 档，不调用任何工具",
  },
];

function reportFor(c, result, assistant) {
  const run = result.run || {};
  return {
    id: c.id, input: c.text, ok: !!result.ok, text: (result.text || "").slice(0, 500),
    ms: result.ms, expect: c.expect,
    expectedTools: c.expectTools, toolsSeen: [...new Set(run.toolNames || [])],
    expectToolsHit: c.expectTools.every((t) => (run.toolNames || []).includes(t)),
    checkPassed: (() => { try { return !!c.check({ ...result, assistant }); } catch { return false; } })(),
    usage: run.usage || null,
  };
}

async function runBotEval({ model, endpoint, out } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xiaojie-ai-eval-bot-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model, baseUrl: endpoint, agentEndpoint: "",
    thinkingLevel: "off", timeoutMs: 120000, runTimeoutMs: 300000,
    features: { tools: true, images: false },
  }), "utf8");
  const assistant = new AssistantService({ userDataDir: dir, ctx: { log: () => {}, selfApp: ["ai-eval"], note: () => 0 } });
  assistant.push({ title: "买牛奶", body: "路过超市时买", priority: "normal" }, "internal");
  assistant.addEvent({ title: "周会", at: "09:30", repeat: "daily", body: "组内同步", scene: "work" });
  assistant.quickAdd("整理周报");
  // 真模型会触发需要审批的工具：自动「允许一次」并记录，模拟用户在场点确认（不是跳过审批）。
  let broker = null;
  const approvalsSeen = [];
  broker = createApprovalBroker({
    file: path.join(dir, "agent", "tool-policy.json"),
    log: () => {},
    onPending: (p) => { approvalsSeen.push(p.tool); setTimeout(() => { try { broker.resolve(p.id, "once"); } catch { /* ignore */ } }, 30); },
  });
  const bot = createBotRuntime({ userData: dir, approvals: broker, getAssistant: () => assistant, log: () => {} });
  const runJournal = createRunJournal({ file: path.join(dir, "agent", "runs.json"), log: () => {} });
  // M1：真实模型评测也走 Harness（routeUser → 工作集 → 本轮工具族 → 回执），不是绕开路由直呼 session。
  const harness = createHarness({ now: () => Date.now() });
  const session = createAiSession({
    userData: dir, log: () => {}, petControl: {
      query: () => ({ state: "idle", states: ["idle", "walk", "sleep"] }),
      command: () => ({ ok: true }), on: () => {},
    },
    bot, getMemory: () => assistant.memory, runJournal,
  });
  const results = [];
  try {
    for (const c of BOT_CASES) {
      process.stderr.write(`[ai-eval:bot] ${c.id}\n`);
      const startedAt = Date.now();
      const beforeKeys = new Set(assistant.worklog.list(100).map((e) => `${e.at}|${e.tool}|${e.runId || ""}`));
      let prepared = null;
      try {
        const snapshot = await session.snapshotForRun(undefined);
        prepared = harness.prepareRun({ text: c.text, snapshot });
      } catch { prepared = null; }
      const r = await session.prompt({
        text: c.text, source: "chat", originKey: "chat", label: "对话",
        ...(prepared ? { prepared } : {}),
        sections: {
          memory: assistant.memory.digest() ? "关于用户（你记住的事）：" + assistant.memory.digest() : undefined,
          // 与生产 ai-companion 的 sections.time 对齐：模型需要当前本地时间才能把「明天下午」落成绝对时间。
          time: "当前本地时间：" + new Date().toLocaleString("zh-CN", { hour12: false }),
        },
        onToolResult: (name, info) => assistant.worklog.recordTool(name, info || {}),
      });
      const record = runJournal.list(1)[0] || {};
      // 用本轮新增的 worklog 条目推断调用过的工具名（仅报告用；工具数真值是回执的 toolCalls）。
      const toolNames = assistant.worklog.list(100)
        .filter((e) => !beforeKeys.has(`${e.at}|${e.tool}|${e.runId || ""}`)).map((e) => e.tool);
      const r2 = { ...r, startedAt, dir, run: { usage: r.usage || null, toolNames } };
      results.push(reportFor(c, r2, assistant));
      process.stderr.write(`[ai-eval:bot] ${c.id} ${r.ok ? "ok" : (r.code || "fail")} ${record.id || ""}\n`);
    }
  } finally {
    try { session.dispose(); } catch { /* ignore */ }
    try { assistant.stop(); } catch { /* ignore */ }
  }
  const report = {
    version: 1, generatedAt: new Date().toISOString(), model, endpoint,
    kind: "bot", cases: results,
    technicalSummary: {
      cases: results.length,
      ok: results.filter((r) => r.ok).length,
      checkPassed: results.filter((r) => r.checkPassed).length,
      approvalsAutoApproved: approvalsSeen.length,
    },
    review: "可选的真实模型评测：自动结果只看工具是否真的调用与状态是否落地，不替代人工判断回复质量。",
  };
  const target = out || "/tmp/xiaojie-ai-eval-bot.json";
  fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  fs.writeFileSync(path.resolve(target), JSON.stringify(report, null, 2));
  process.stdout.write(`${path.resolve(target)}\n${JSON.stringify(report.technicalSummary)}\n`);
  return report;
}

module.exports = { runBotEval, BOT_CASES };
