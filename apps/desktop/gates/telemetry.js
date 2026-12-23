// gates/telemetry.js — 遥测门禁：证明采集链路真实、脱敏、限流且不卡主线程。
"use strict";
const { gateCtx } = require("./context.js");
const { monitorEventLoopDelay } = require("perf_hooks");
const { runtimeRequire } = require("./runtime.js");
const { BUDGETS } = runtimeRequire("../dist/vendor/pet-telemetry.cjs");

function runTelemetryGate() {
  setTimeout(async () => {
    const { fs, path, win, wait, log, finishGate, toastUser, telemetrySnapshot, telemetryConfigPath } = gateCtx();
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] TELEMETRY ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const configFile = telemetryConfigPath;
    const dir = path.dirname(configFile);
    const jsonl = path.join(dir, "current.jsonl");
    const previous = `${jsonl}.1`;
    const writeConfig = (obj) => fs.writeFileSync(configFile, JSON.stringify(obj), "utf8");
    const snap = () => telemetrySnapshot();
    const waitFor = async (pred, timeout = 8000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = pred();
        if (v) return v;
        await wait(120);
      }
      return null;
    };
    const readLines = () => {
      try { return fs.readFileSync(jsonl, "utf8").split("\n").filter(Boolean); } catch { return []; }
    };
    const markers = ["遥测隐私夹具", "/Users/"];
    const leaked = () => readLines().some((line) => markers.some((m) => line.includes(m)));
    try {
      writeConfig({ level: "normal" });
      const t0 = Date.now();
      let s0 = null;
      while (Date.now() - t0 < 6000) {
        s0 = snap();
        if (s0 && s0.metrics && s0.metrics.fps != null) break;
        await wait(200);
      }
      mark("default-config", !!s0 && s0.config.level === "normal", s0 ? `level=${s0.config.level}` : "no snapshot");
      mark("normal-metrics", !!s0 && s0.metrics && s0.metrics.fps >= 0,
        s0 && s0.metrics ? `fps=${s0.metrics.fps} at=${s0.metrics.at}` : "missing");
      // 预算采样必须取「稳态」，不能取启动窗口：第一份 metrics 覆盖的是
      // 首帧预热/素材上传/引导登场，测的是冷启动而不是运行期手感（历史假 FAIL 来源）。
      // 等渲染器至少跑过 6s 再取最新一份 2s 窗口。
      const bootAt = Date.now();
      const steady = await waitFor(() => {
        const m = snap().metrics;
        return m && m.fps != null && m.at && (Date.now() - bootAt >= 6000) ? m : null;
      }, 12000) || (s0 && s0.metrics);
      const lines = await waitFor(() => (readLines().length ? readLines() : null), 6000) || [];
      let parsed = 0;
      for (const line of lines) {
        try { JSON.parse(line); parsed += 1; } catch { /* 半截行 */ }
      }
      mark("file-jsonl", lines.length > 0 && parsed === lines.length, `lines=${lines.length} parsed=${parsed}`);

      // 隐私：触发一条已知文本的通知，遥测只能出现长度，不能出现原文或 home 路径。
      const marker = "遥测隐私夹具不要落盘";
      toastUser(marker, "calm");
      await wait(800);
      const ev = (snap().events || []).find((e) => e.type === "assistant.notify" && e.kind === "toast");
      mark("event-schema", !!ev && ev.len === marker.length, ev ? `len=${ev.len}` : "missing");
      await wait(400);
      mark("privacy-no-text", !leaked(), leaked() ? "发现原文或绝对路径" : "clean");

      // 限流：灌 1000 条交互事件，宿主必须丢弃一部分。
      const beforeDropped = Object.values(snap().admission.dropped || {}).reduce((a, b) => a + b, 0);
      const h = monitorEventLoopDelay({ resolution: 20 });
      h.enable();
      await win.webContents.executeJavaScript(
        `(() => { for (let i = 0; i < 1000; i++) window.petAPI.telemetryEvent("ui.interaction", { kind: ["click","drag","throw","wheel","dblclick"][i % 5] }); return true; })()`,
        true
      ).catch(() => null);
      await wait(1200);
      h.disable();
      const afterDropped = Object.values(snap().admission.dropped || {}).reduce((a, b) => a + b, 0);
      mark("rate-cap", afterDropped - beforeDropped > 0,
        `dropped ${beforeDropped}->${afterDropped}`);
      const p99 = h.percentile(99) / 1e6;
      mark("main-loop-p99", p99 < BUDGETS.loopP99Ms, `p99=${p99.toFixed(1)}ms`);

      // focus：临时把 lifecycle 提到 debug，到期自动回落。
      writeConfig({ level: "normal", focus: { domain: "lifecycle", until: new Date(Date.now() + 2000).toISOString() } });
      const focused = await waitFor(() => snap().levels.lifecycle === "debug", 3000);
      mark("focus-on", !!focused, `levels.lifecycle=${snap().levels.lifecycle}`);
      await wait(2600);
      mark("focus-ttl", snap().levels.lifecycle === "normal", `levels.lifecycle=${snap().levels.lifecycle}`);

      // 滚动：把上限压到 1KB，灌不同事件直到出现 .1 文件。
      writeConfig({ level: "debug", limits: { maxBytes: 1024 } });
      for (let i = 0; i < 30 && !fs.existsSync(previous); i++) {
        await win.webContents.executeJavaScript(
          `(() => { for (let i = 0; i < 20; i++) window.petAPI.telemetryEvent("ui.interaction", { kind: ["click","drag","throw","wheel","dblclick"][i % 5] }); return true; })()`,
          true
        ).catch(() => null);
        await wait(300);
      }
      mark("file-rotation", fs.existsSync(previous), `previous=${fs.existsSync(previous)}`);

      // 预算：稳态采样必须满足既有真值。
      mark("budget-fps", !!steady && steady.fps >= BUDGETS.fpsMin, steady ? `fps=${steady.fps}` : "missing");
      mark("budget-desync", !!steady && (steady.desyncMax == null || steady.desyncMax <= BUDGETS.desyncMax),
        steady ? `desyncMax=${steady.desyncMax}` : "missing");
      mark("budget-ghost", !!steady && !(steady.doubleMax > 0), steady ? `doubleMax=${steady.doubleMax}` : "missing");
    } catch (e) {
      mark("exception", false, e.message);
    } finally {
      try { writeConfig({ level: "normal" }); } catch { /* ignore */ }
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] TELEMETRY-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4000);
}

module.exports = { runTelemetryGate };
