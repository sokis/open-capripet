// gates/mood.js — 情绪工具门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runMoodGate() {
  setTimeout(async () => {
    const { win, wait, log, assistant, showPanel, pushToPanel, fs, path, evidenceDir } = gateCtx();
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] MOOD ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    };
    const dbg = () => win && !win.isDestroyed()
      ? win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null)
      : Promise.resolve(null);
    const send = (c) => { if (win && !win.isDestroyed()) win.webContents.send("pet:cmd", c); };
    const snap = () => assistant.moodSnapshot();

    // 1. 服务层：二维真值、provider 状态、AI 默认关闭且不联网
    const s0 = snap();
    mark("snapshot", s0.ok && Number.isFinite(s0.state.valence) && Number.isFinite(s0.state.arousal),
      `v=${s0.state.valence} a=${s0.state.arousal} key=${s0.feedback.key}`);
    const providers = s0.providers || [];
    const remote = providers.find((p) => p.kind === "remote-ai" || p.id === "remote-ai");
    mark("providers", providers.length >= 2 && remote && remote.state === "disabled",
      `providers=${JSON.stringify(providers.map((p) => `${p.id}:${p.state}`))}`);
    mark("ai-off", s0.ai.enabled === false && s0.ai.schema === "mood-input/1",
      `enabled=${s0.ai.enabled} schema=${s0.ai.schema} endpoint=${s0.ai.endpoint || "-"}`);

    // 2. 手动设定：真实落盘 + 锁定不被外部弱信号冲掉
    const moodKey = (s0.moods || [])[0];
    const setR = assistant.setMood(moodKey);
    await wait(250);
    const s1 = snap();
    mark("explicit-mood", setR.ok && s1.manual && s1.manual.key === moodKey,
      `manual=${JSON.stringify(s1.manual)} v=${s1.state.valence} a=${s1.state.arousal}`);
    const hold = assistant.nudgeMood({ mode: "target", valence: -0.9, arousal: 0.95,
      source: "external", reason: "门禁：试图冲掉用户选择" });
    const s2 = snap();
    mark("manual-hold", hold.ok === false && hold.error === "manual-hold" &&
      Math.abs(s2.state.valence - s1.state.valence) < 0.02,
      `nudge=${JSON.stringify(hold)} v=${s2.state.valence} want=${s1.state.valence}`);

    // 3. 回到自动 + 外部 delta 真的改变连续值，且输入可追溯
    assistant.clearMood();
    const v3 = snap().state.valence;
    const nud = assistant.nudgeMood({ mode: "delta", dv: 0.35, da: 0.15,
      source: "gate", reason: "门禁：外部增量" });
    const s3 = snap();
    mark("nudge-delta", nud.ok && s3.state.valence > v3 + 0.05,
      `v ${v3}→${s3.state.valence} a=${s3.state.arousal} inputs=${s3.inputs.length}`);
    mark("inputs-traceable", (s3.inputs || []).some((i) => i.source === "gate"),
      `last=${JSON.stringify((s3.inputs || []).slice(-1)[0] || null)}`);

    // 4. 渲染端：brief 真的送达弹簧目标，且默认冻结（画面不被擅自改动）
    assistant.emitBrief(true);
    await wait(1300);
    const d0 = await dbg();
    mark("renderer-linked", d0 && d0.mood && d0.mood.updates > 0 &&
      Math.abs(d0.mood.tv - s3.state.valence) < 0.25,
      `updates=${d0 ? d0.mood.updates : "-"} target.v=${d0 ? d0.mood.tv : "-"} brief.v=${s3.state.valence}`);
    mark("render-off-by-default", d0 && d0.moodOn === false && d0.uMoodOn === 0 &&
      d0.mood.params && d0.mood.params.speed === 1,
      `moodOn=${d0 ? d0.moodOn : "-"} uMoodOn=${d0 ? d0.uMoodOn : "-"} speed=${d0 && d0.mood.params ? d0.mood.params.speed : "-"}`);

    // 5. 表现层开关是真的：开后 shader uniform 打开、倍率不再恒 1
    send({ type: "moodRender", on: true });
    await wait(1500);
    const d1 = await dbg();
    const p0 = d0 && d0.mood ? d0.mood.params : null;
    const p1 = d1 && d1.mood ? d1.mood.params : null;
    const keys = ["speed", "accel", "pulse", "rest", "lean", "breathFreq", "breathAmp",
      "bob", "fin", "warm", "energy", "interval", "blink", "poke", "glow", "rim"];
    const diffs = p0 && p1 ? keys.filter((k) => Math.abs((p0[k] ?? 0) - (p1[k] ?? 0)) > 0.001) : [];
    mark("render-toggle-real", d1 && d1.moodOn === true && d1.uMoodOn === 1 && diffs.length >= 3,
      `moodOn=${d1 ? d1.moodOn : "-"} uMoodOn=${d1 ? d1.uMoodOn : "-"} changed=[${diffs.join(",")}]`);
    const ap = snap().applied;
    const app = ap && (ap.params || ap);       // 渲染端上报结构：{ at, key, params:{speed,...} }
    mark("applied-reported", app && Number.isFinite(app.speed),
      `applied.params.speed=${app ? app.speed : "-"} at=${snap().appliedAt || "-"}`);

    // 6. 面板取证：切到情绪页并截图
    try {
      showPanel();
      pushToPanel("assistant:view", "mood");
      await wait(900);
      const panelWin = gateCtx().panelWin;
      if (panelWin && !panelWin.isDestroyed()) {
        const img = await panelWin.capturePage();
        fs.writeFileSync(path.join(evidenceDir(), "mood-panel.png"), img.toPNG());
        mark("panel-shot", true, "evidence/mood-panel.png");
      } else mark("panel-shot", false, "panel missing");
    } catch (e) { mark("panel-shot", false, e.message); }

    send({ type: "moodRender", on: null });   // 还原，不把门禁的临时覆盖留给正式实例
    const all = checks.every((c) => c.pass);
    log(`[gate] MOOD-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    // 退出统一由全局 --gate-exit 定时器负责
  }, 5000);
}

module.exports = { runMoodGate };
