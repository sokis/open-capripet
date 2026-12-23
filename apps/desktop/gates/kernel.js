// gates/kernel.js — 微内核门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runKernelGate() {
  const { kernel, pluginManager, packHost, assistant, settings, win, wait, log, fs, path, screen, finishGate, argValue, currentViewportKind, PLUGIN_POLICY } = gateCtx();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] KERNEL ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null);
  setTimeout(async () => {
    try {
      const caps = kernel.capabilities.list().map((c) => c.name);
      mark("main-capabilities", caps.includes("weather.visual"), caps.join(","));
      mark("main-plugins", kernel.plugins.list().includes("weather-visual"), kernel.plugins.list().join(","));
      mark("policy-user-code-on",
        PLUGIN_POLICY.userCodeEnabled === true && PLUGIN_POLICY.sandbox === "quickjs-wasm",
        JSON.stringify(PLUGIN_POLICY));

      const dup = await kernel.plugins.activate({
        id: "weather-visual", version: "1.0.0", apiVersion: 1,
        capabilities: [], permissions: [], setup: () => {},
      });
      mark("reject-duplicate", !dup.ok, dup.error || "unexpected ok");

      const { runtimeRequire } = require("./runtime.js");
      const { startPluginSandbox } = runtimeRequire("../dist/vendor/pet-kernel.cjs");
      const seen = [];
      const granted = await startPluginSandbox({
        id: "gate-demo", permissions: [], code: 'ctx.log("sandbox-ok")',
        host: { log: (m) => seen.push(m) },
      });
      mark("sandbox-granted", granted.ok && seen.includes("sandbox-ok"), JSON.stringify(granted.error || seen));
      granted.sandbox?.dispose();

      const denied = await startPluginSandbox({
        id: "gate-deny", permissions: [],
        code: 'ctx.log(typeof require + "/" + typeof process)',
        host: { log: (m) => seen.push(m) },
      });
      mark("sandbox-no-node", denied.ok && seen.includes("undefined/undefined"), seen.join("|"));
      denied.sandbox?.dispose();

      const d = await dbg();
      const rk = d && d.kernel;
      mark("renderer-capabilities",
        !!rk && rk.capabilities.includes("sprite.provider") && rk.capabilities.includes("render.overlay"),
        rk ? rk.capabilities.join(",") : "missing");
      mark("renderer-plugins",
        !!rk && rk.plugins.includes("overlay-weather") && rk.plugins.includes("sprite-core"),
        rk ? rk.plugins.join(",") : "missing");
      mark("renderer-boot", !!(d && d.bootId), d ? String(d.bootId) : "missing");
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] KERNEL-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}


module.exports = { runKernelGate };
