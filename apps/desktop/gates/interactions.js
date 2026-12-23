// gates/interactions.js — 包级互动门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runInteractionsGate() {
  const { app, argValue, assistant, packHost, pluginManager, toastUser, interactionWeather, finishGate, win, wait, log, fs, path } = gateCtx();
  if (packHost) packHost.stop();
  const checks = [];
  const mark = (name, ok, detail) => {
    checks.push({ name, pass: !!ok });
    log(`[gate] INTERACTIONS ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };
  const dbg = () => Promise.race([
    win.webContents.executeJavaScript("window.__petDebug ? window.__petDebug() : null", true).catch(() => null),
    wait(1500).then(() => null),
  ]);
  const waitDebug = async (pred, timeout = 6000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const d = await dbg();
      if (d && pred(d)) return d;
      await wait(150);
    }
    return null;
  };
  const waitBubble = async (text, timeout = 5000) => {
    const d = await waitDebug((x) => typeof x.bubbleText === "string" && x.bubbleText.includes(text), timeout);
    return !!d;
  };

  setTimeout(async () => {
    try {
      if (!packHost) throw new Error("packHost 未初始化");
      const fixture = argValue("--gate-fixture=");
      if (!fixture) throw new Error("缺少 --gate-fixture");

      // 临时复制 test-pixel 并启用气泡，避免把互动规则塞进仓库夹具影响其它门禁。
      const dir = path.join(app.getPath("userData"), "interaction-pack");
      fs.rmSync(dir, { recursive: true, force: true });
      fs.cpSync(fixture, dir, { recursive: true });
      const packRaw = JSON.parse(fs.readFileSync(path.join(dir, "pack.json"), "utf8"));
      packRaw.bubble = { ...(packRaw.bubble || {}), enabled: true };
      // 默认密度：门禁夹具也关掉自主闲聊，验证静置窗口不会自己冒泡。
      packRaw.behaviors = { ...(packRaw.behaviors || {}), idleBubbleSec: 0 };
      fs.writeFileSync(path.join(dir, "pack.json"), JSON.stringify(packRaw, null, 2));
      fs.writeFileSync(path.join(dir, "interactions.json"), JSON.stringify({
        specVersion: 1,
        rules: [
          { id: "rain-click", when: { event: ["click"], weather: ["rain"] },
            do: { bubble: "互动-雨天", tone: "curious", play: "drag",
              task: { title: "互动任务", dueMin: 10 } } },
          { id: "rain-second", when: { event: ["click"], weather: ["rain"] },
            do: { bubble: "互动-第二条" } },
          { id: "clear-click", when: { event: ["click"], weather: ["clear"] },
            do: { bubble: "互动-晴天" } },
          // 规则词表只有 clear/rain/snow：雷暴要按「下雨」算，风天要按晴天算
          { id: "snow-click", when: { event: ["click"], weather: ["snow"] },
            do: { bubble: "互动-雪天" } },
        ],
      }));

      // 非法规则必须在导入阶段被拒绝。
      const badDir = path.join(app.getPath("userData"), "interaction-bad");
      fs.rmSync(badDir, { recursive: true, force: true });
      fs.cpSync(fixture, badDir, { recursive: true });
      fs.writeFileSync(path.join(badDir, "interactions.json"), JSON.stringify({ specVersion: 1, rules: [] }));
      let badCode = null;
      try { packHost.importFrom(badDir); }
      catch (e) { badCode = (e.issues && e.issues[0] && e.issues[0].code) || e.message; }
      mark("int-invalid", badCode === "E_INT_RULES", String(badCode));

      packHost.importFrom(dir);
      const switched = await packHost.switchTo({ pack: "test-pixel", skin: null });
      const ready = await waitDebug((d) => d.packId === "test-pixel", 8000);
      // 规则数按夹具真值断言（加了一条 snow-click 后是 4），不再写死 3
      const ruleCount = packHost.interactions().length;
      mark("int-loaded",
        switched.ok && !!ready && ruleCount === 4,
        `ok=${switched.ok} ready=${!!ready} rules=${ruleCount}`);

      // 动作目录：宿主加载到、渲染器 config 也拿到；两边都缺就是接线漏了。
      const catalogIds = (packHost.actions && packHost.actions()) || [];
      const dCat = await dbg();
      mark("int-catalog",
        !!(catalogIds.some((a) => a.id === "drag")
          && dCat && Array.isArray(dCat.catalog) && dCat.catalog.includes("drag")),
        `host=${catalogIds.length} renderer=${JSON.stringify((dCat && dCat.catalog) || [])}`);

      // 等助理拿到门禁天气样本（雨），再点击。
      const tw = Date.now();
      while (Date.now() - tw < 8000) {
        const b = assistant && assistant.brief ? assistant.brief() : null;
        if (b && b.weather) break;
        await wait(150);
      }
      mark("int-weather", interactionWeather() === "rain", interactionWeather());

      // 规则词表一致性：雷暴天必须命中「雨天」规则（不能因为行为词表是 storm 就失配），
      // 风天必须命中「晴天」规则，雪天命中「雪天」规则。
      const setWeather = (w) => {
        assistant.weather = { desc: "门禁", temp: 10, rain: false, snow: false, storm: false,
          wind: 5, rainProb: 10, summary: "门禁", ...w };
        assistant.emitBrief(true);
      };
      // 只断词表映射（点击→规则→气泡那条链由 int-weather/int-click-bubble 覆盖；
      // 这里再点三次会把过刺激阈值打满，反而测不到东西）。
      setWeather({ rain: true, storm: true, rainProb: 90 });
      await wait(300);
      mark("int-weather-storm-as-rain", interactionWeather() === "rain", interactionWeather());
      setWeather({ wind: 55 });
      await wait(300);
      mark("int-weather-wind-as-clear", interactionWeather() === "clear", interactionWeather());
      setWeather({ snow: true });
      await wait(300);
      mark("int-weather-snow", interactionWeather() === "snow", interactionWeather());
      // 还原成雨，后面的断言仍按雨天跑
      setWeather({ rain: true, rainProb: 90 });
      await wait(300);
      // 换包后渲染器刚重载完，先让输入管线稳定一瞬，再模拟点击。
      await wait(1000);

      await win.webContents.executeJavaScript(`
        document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, screenX: 64, screenY: 64, clientX: 64, clientY: 64, buttons: 1 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, screenX: 64, screenY: 64, clientX: 64, clientY: 64, buttons: 0 }));
      `, true);
      mark("int-click-bubble", await waitBubble("互动-雨天"), "bubble");
      const d = await dbg();
      const text = (d && d.bubbleText) || "";
      mark("int-miss-skip", !text.includes("互动-晴天"), text);
      mark("int-order", !text.includes("互动-第二条"), text);
      mark("int-play", !!(await waitDebug((x) => x.state === "drag", 3000)), "state=drag");
      mark("int-task",
        pluginManager.listTasks().some((t) => t.title === "互动任务" && t.pluginId === "pack:test-pixel"),
        "interaction task");

      // 连点先烦：2.5s 内第 4 次点击不再进欢呼轮播，渲染器留下拒绝记录。
      for (let i = 0; i < 4; i++) {
        await win.webContents.executeJavaScript(`
          document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, screenX: 64, screenY: 64, clientX: 64, clientY: 64, buttons: 1 }));
          window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, screenX: 64, screenY: 64, clientX: 64, clientY: 64, buttons: 0 }));
        `, true);
        await wait(300);
      }
      const dOver = await waitDebug((x) => x.overstim && x.overstim.refused > 0, 3000);
      mark("int-overstim", !!(dOver && dOver.overstim.annoyed),
        dOver ? `refused=${dOver.overstim.refused} annoyed=${dOver.overstim.annoyed}` : "missing");

      // 右键菜单会接管后续鼠标事件：mousedown 若不筛按键，pressing 会卡住，
      // 之后鼠标扫过宠物就被当成拖动（用户反馈的「宠物黏着鼠标」）。
      await win.webContents.executeJavaScript(`
        document.dispatchEvent(new MouseEvent('mousedown', {
          bubbles: true, button: 2, buttons: 2,
          screenX: 64, screenY: 64, clientX: 64, clientY: 64
        }));
      `, true);
      const dRight = await dbg();
      mark("int-right-no-press",
        !!(dRight && dRight.feel && dRight.feel.pressing === false),
        dRight && dRight.feel ? `pressing=${dRight.feel.pressing}` : "no debug");
      // 清理：旧实现会把按压状态与长按计时器留给后续用例
      await win.webContents.executeJavaScript(`
        window.dispatchEvent(new MouseEvent('mouseup', {
          bubbles: true, button: 0, buttons: 0,
          screenX: 64, screenY: 64, clientX: 64, clientY: 64
        }));
      `, true);

      // 窗口外松开时 mouseup 可能丢失；buttons 位已说明左键抬起，
      // 必须立刻退出拖动，否则宠物会一直跟着光标走。
      await win.webContents.executeJavaScript(`
        document.dispatchEvent(new MouseEvent('mousedown', {
          bubbles: true, button: 0, buttons: 1,
          screenX: 64, screenY: 64, clientX: 64, clientY: 64
        }));
        window.dispatchEvent(new MouseEvent('mousemove', {
          bubbles: true, button: 0, buttons: 0,
          screenX: 84, screenY: 84, clientX: 84, clientY: 84
        }));
      `, true);
      const dLost = await dbg();
      mark("int-lost-up-no-drag",
        !!(dLost && dLost.feel && dLost.feel.pressing === false && dLost.feel.dragging === false),
        dLost && dLost.feel ? `pressing=${dLost.feel.pressing} dragging=${dLost.feel.dragging}` : "no debug");
      await win.webContents.executeJavaScript(`
        window.dispatchEvent(new MouseEvent('mouseup', {
          bubbles: true, button: 0, buttons: 0,
          screenX: 84, screenY: 84, clientX: 84, clientY: 84
        }));
      `, true);

      // G1：长句完整多行，不再用省略号静默截断；G2 再验 band 几何与不遮挡。
      const longText = "这是一句很长很长的门禁测试文案，用来确认宠物头顶的气泡会换行显示，用户可以完整读完。";
      toastUser(longText, "curious");
      let seen = false, fit = null;
      for (let i = 0; i < 25; i++) {
        await wait(100);
        const d = await dbg();
        if (d && d.bubbleText === longText) {
          seen = true;
          fit = await win.webContents.executeJavaScript(`(() => {
            const b = document.getElementById('bubble');
            if (!b) return null;
            const cs = getComputedStyle(b);
            const br = b.getBoundingClientRect();
            const px = (v) => parseFloat(v) || 0;
            const line = px(cs.lineHeight) || 15;
            const oneLine = line + px(cs.paddingTop) + px(cs.paddingBottom)
              + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
            return {
              normal: cs.whiteSpace === 'normal',
              ellipsis: cs.textOverflow === 'ellipsis',
              fullText: b.querySelector('.bubble-text')?.textContent === ${JSON.stringify(longText)},
              height: Math.round(br.height),
              oneLine: Math.round(oneLine),
              top: Math.round(br.top), bottom: Math.round(br.bottom),
              winH: innerHeight, winW: innerWidth,
              left: Math.round(br.left), right: Math.round(br.right)
            };
          })()`).catch(() => null);
          if (fit) break;
        }
      }
      mark("int-long-bubble-multiline",
        seen && !!fit &&
        fit.normal && !fit.ellipsis && fit.fullText &&
        fit.height > fit.oneLine + 2 &&
        fit.bottom <= fit.winH + 1 &&
        fit.left >= -1 && fit.right <= fit.winW + 1,
        fit ? `seen=${seen} ${JSON.stringify(fit)}` : "no bubble");

      // 默认密度：关掉自主闲聊后，静置窗口内不再自动冒泡（上一条气泡已过期）。
      await wait(10000);
      const dQuiet = await dbg();
      const quietText = (dQuiet && dQuiet.bubbleText) || "";
      mark("int-idle-quiet", quietText === "", quietText || "silent");
    } catch (e) {
      mark("exception", false, e.message);
    }
    const all = checks.every((c) => c.pass);
    log(`[gate] INTERACTIONS-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
    finishGate(all ? 0 : 1);
  }, 3500);
}

// ---------- 热换肤门禁 ----------
// runSkinHotswapGate 已迁到 skin-hotswap.js。
// ---------- 托盘 ----------
// makeTrayIcon 已迁到 tray-icon.js。

module.exports = { runInteractionsGate };
