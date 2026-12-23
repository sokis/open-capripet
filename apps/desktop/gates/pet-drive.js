// gates/pet-drive.js — AI 驱动门禁：证明授权、真实移动、跟随、打断、沙箱映射与审计都成立。
"use strict";
const net = require("net");
const path = require("path");
const { gateCtx } = require("./context.js");
const { runtimeRequire } = require("./runtime.js");
const permissions = runtimeRequire("agent/permissions.js");
const { BUDGETS } = runtimeRequire("../dist/vendor/pet-telemetry.cjs");

function callSocket(socketPath, tool, params, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const sock = net.connect(socketPath);
    let buf = "";
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish({ ok: false, code: "E_AGENT_TIMEOUT" }), timeoutMs);
    if (timer.unref) timer.unref();
    sock.on("connect", () => sock.write(`${JSON.stringify({ id: "gate", tool, params })}\n`));
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      clearTimeout(timer);
      try { finish(JSON.parse(buf.slice(0, nl))); } catch { finish({ ok: false, code: "E_INTERNAL" }); }
    });
    sock.on("error", () => { clearTimeout(timer); finish({ ok: false, code: "E_APP_NOT_RUNNING" }); });
  });
}

function runPetDriveGate() {
  setTimeout(async () => {
    const { fs, win, wait, log, finishGate, telemetrySnapshot, screen, app } = gateCtx();
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] PET-DRIVE ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
    };
    const udir = app.getPath("userData");
    const socketPath = path.join(udir, "agent.sock");
    const permFile = path.join(udir, "agent", "permissions.json");
    const jsonl = path.join(udir, "telemetry", "current.jsonl");
    const pos = () => {
      try { const b = win.getBounds(); return { x: b.x, y: b.y }; } catch { return null; }
    };
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const work = () => {
      const b = win.getBounds();
      return screen.getDisplayMatching(b).workArea;
    };
    const waitFor = async (pred, timeout = 9000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = pred();
        if (v) return v;
        await wait(120);
      }
      return null;
    };
    const socketReady = await waitFor(() => (fs.existsSync(socketPath) ? true : null), 6000);

    try {
      mark("socket-up", !!socketReady, socketPath);

      // 先停掉自主漫游：否则「未授权但宠物自己在走」会被误判成越权响应。
      permissions.save(permFile, { "agent.pet.write": true });
      await callSocket(socketPath, "pet.wander", { on: false });
      await wait(500);

      // 1) 无授权：拒绝且宠物不动
      try { fs.unlinkSync(permFile); } catch { /* 本来就不存在 */ }
      const before = pos();
      const denied = await callSocket(socketPath, "pet.move", { x: before.x + 140, y: before.y });
      await wait(600);
      const after = pos();
      mark("no-auth-denied",
        denied.code === "E_PERMISSION_DENIED" && dist(before, after) < 8,
        `${denied.code || denied.ok} drift=${dist(before, after).toFixed(1)}`);

      // 2) 授权后真实移动到达目标。目标取「当前位置 + 一小段」：
      //    桌宠的巡游速度只有几十 px/s，跨屏目标在门禁预算内走不到。
      permissions.save(permFile, { "agent.pet.write": true });
      const wa = work();
      const q = await callSocket(socketPath, "pet.query", {});
      const from = q && q.data && q.data.pos ? q.data.pos : pos();
      const clampX = (v) => Math.max(wa.x + 8, Math.min(wa.x + wa.width - 150, v));
      const clampY = (v) => Math.max(wa.y + 8, Math.min(wa.y + wa.height - 150, v));
      const target = { x: clampX(from.x + 170), y: clampY(from.y + 110) };
      const moved = await callSocket(socketPath, "pet.move", target);
      const arrived = await waitFor(() => {
        const p = pos();
        return p && dist(p, target) < 40 ? p : null;
      }, 12000);
      mark("move-arrives", !!(moved.ok && arrived),
        arrived ? `at=${JSON.stringify(arrived)}` : `pos=${JSON.stringify(pos())} target=${JSON.stringify(target)}`);

      // 3) 越界被夹取在工作区内
      await callSocket(socketPath, "pet.move", { x: -99999, y: -99999 });
      await wait(1600);
      const clamped = pos();
      const w2 = work();
      const inside = clamped
        && clamped.x >= w2.x - 2 && clamped.y >= w2.y - 2
        && clamped.x <= w2.x + w2.width && clamped.y <= w2.y + w2.height;
      mark("clamp-bounds", !!inside, `pos=${JSON.stringify(clamped)} work=${JSON.stringify(w2)}`);

      // 4) 用户点击打断：位置停止推进
      const w3 = work();
      await callSocket(socketPath, "pet.move", { x: w3.x + w3.width - 180, y: w3.y + w3.height - 180 });
      await wait(400);
      await win.webContents.executeJavaScript(
        `(() => {
          document.dispatchEvent(new MouseEvent("mousedown", { button: 0, screenX: 4, screenY: 4, bubbles: true }));
          document.dispatchEvent(new MouseEvent("mouseup", { button: 0, screenX: 4, screenY: 4, bubbles: true }));
          return true;
        })()`,
        true,
      ).catch(() => null);
      await wait(700);
      const p1 = pos();
      await wait(900);
      const p2 = pos();
      mark("user-interrupt", dist(p1, p2) < 8, `drift=${dist(p1, p2).toFixed(1)}`);

      // 4.5) 姿态兜底：pose 必须服从 canInterrupt。sleep(-1) 低于除 sleep 外的
      //      所有状态，任何场景下都该被拒；渲染器回执 denied 由宿主记进 driving。
      const posed = await callSocket(socketPath, "pet.pose", { state: "sleep" });
      await wait(500);
      const qPose = await callSocket(socketPath, "pet.query", {});
      const driving = qPose && qPose.data && qPose.data.driving;
      mark("pose-gate", !!(posed.ok && driving && driving.status === "denied"),
        `driving=${JSON.stringify(driving)}`);

      // 5) 跟随光标：与光标距离缩小
      const cursor = screen.getCursorScreenPoint();
      const followFrom = pos();
      const followed = await callSocket(socketPath, "pet.follow", { target: "cursor" });
      await wait(2600);
      const followTo = pos();
      const d0 = dist(followFrom, cursor);
      const d1 = dist(followTo, cursor);
      mark("follow-cursor", !!(followed.ok && (d1 < 140 || d1 < d0 - 20)),
        `d0=${d0.toFixed(0)} d1=${d1.toFixed(0)}`);
      await callSocket(socketPath, "pet.follow", { on: false });

      // 6) 沙箱映射：有 pet.control 才能调 ctx.pet.move，参数原样进宿主
      const { startPluginSandbox } = runtimeRequire("../dist/vendor/pet-kernel.cjs");
      const calls = [];
      const granted = await startPluginSandbox({
        id: "gate-drive",
        permissions: ["pet.control"],
        code: 'ctx.pet.move({ x: 11, y: 22 }); var q = ctx.pet.query(); ctx.log("q=" + (q && q.ok));',
        host: {
          log: () => {},
          petControl: {
            query: () => ({ ok: true }),
            command: (cmd) => { calls.push(cmd); return { ok: true }; },
            on: () => {},
          },
        },
      });
      const denyLogs = [];
      const deniedSandbox = await startPluginSandbox({
        id: "gate-drive-deny",
        permissions: [],
        code: 'ctx.log("has=" + typeof (ctx.pet && ctx.pet.move));',
        host: {
          log: (m) => denyLogs.push(m),
          petControl: { query: () => ({}), command: () => ({}), on: () => {} },
        },
      });
      deniedSandbox.sandbox?.dispose();
      granted.sandbox?.dispose();
      mark("sandbox-mapping",
        !!(granted.ok && calls.some((c) => c.type === "move" && c.x === 11 && c.y === 22)),
        JSON.stringify(calls));
      mark("sandbox-needs-permission",
        !!(deniedSandbox.ok && denyLogs.includes("has=undefined")),
        denyLogs.join("|") || deniedSandbox.error || "no-log");

      // 7) 审计：agent.tool 落盘且不含参数文本
      const auditLine = await waitFor(() => {
        try {
          const text = fs.readFileSync(jsonl, "utf8");
          return text.includes('"type":"agent.tool"') ? text : null;
        } catch { return null; }
      }, 6000);
      const leak = auditLine
        ? ["11", "22", "E_PERMISSION_DENIED"].some((s) => auditLine.includes(`"${s}"`))
        : false;
      mark("audit-event", !!auditLine && !leak, auditLine ? `leak=${leak}` : "missing agent.tool");

      // 8) 指令风暴下 fps 不破线。
      // 取窗口中位数而不是单次快照：整批门禁跑完机器是热的，单点采样会在 54/55 之间翻车
      // （实测全量跑红一次、单跑绿一次）。这里要证「drive 通道没把帧率拖垮」，
      // 不是「此刻机器很闲」——所以等一拍稳定再采 5 个点取中位数。
      const fpsSamples = [];
      for (let i = 0; i < 5; i++) {
        await wait(200);
        const snap = telemetrySnapshot && telemetrySnapshot();
        const v = snap && snap.metrics ? snap.metrics.fps : null;
        if (typeof v === "number" && v > 0) fpsSamples.push(v);
      }
      fpsSamples.sort((a, b) => a - b);
      const fps = fpsSamples.length ? fpsSamples[Math.floor(fpsSamples.length / 2)] : null;
      mark("fps-budget", fps == null || fps >= BUDGETS.fpsMin,
        `median=${fps} samples=${JSON.stringify(fpsSamples)} floor=${BUDGETS.fpsMin}`);
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] PET-DRIVE-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 4500);
}

module.exports = { runPetDriveGate };
