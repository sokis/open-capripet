// runtime/ui.js — 拖拽、点击与托盘指令。

import { state, uiEvent, wantCfg } from "./state.js";
import { setClickThrough } from "./assistant.js";
import { feelWarm, noteInteract, pauseRoam, pickMicro, roamCfg, spawnFx, spawnRipple } from "./behavior.js";
import { PATCHABLE_FALLBACK } from "../../../dist/vendor/renderer/pet-render-util.js";
import { dismissBubble, hitBubbleRegion, pick, speak } from "./bubble.js";
import { clearDrive } from "./drive.js";
import { markApproachInterrupted } from "./drives.js";
import { cancelActive, noteLocal } from "./action-lifecycle.js";
import { canInterrupt, setState } from "./machine.js";
import { act } from "./intent.js";
import { reloadPersonaLines } from "./media.js";
import { noteOverstim, refuseOverstim } from "./overstim.js";
import { logAware, onSysStats } from "./pointer.js";
import { hotSwapSkin } from "./scene.js";
import { clamp } from "../../../dist/vendor/renderer/pet-render-util.js";
import { closeRing, hitRingAt } from "../capabilities/ring.js";
import { toggleRingByGesture } from "../capabilities/ring-gesture.js";
import { ringOpenPointerAction } from "../capabilities/ring-layout.js";
import { pickWorkArea, clampPetTarget } from "../../../dist/vendor/renderer/pet-roam.js";

// 单击反应池：优先目录里 tags 含 click 的状态；没有目录的旧包回退老列表。
export function clickReactions() {
  const catalog = Array.isArray(state.config.actions) ? state.config.actions : [];
  const fromCatalog = catalog
    .filter((a) => Array.isArray(a.tags) && a.tags.includes("click"))
    .flatMap((a) => (Array.isArray(a.states) ? a.states : []))
    .filter((s) => !!state.config.animations[s]);
  if (fromCatalog.length) return fromCatalog;
  // 旧包没有目录：保持原有行为，不因为升级目录把宠物点没了。
  const cfgList = state.config.behaviors && state.config.behaviors.interactions
    ? state.config.behaviors.interactions.clickReactions
    : null;
  const list = Array.isArray(cfgList) && cfgList.length
    ? cfgList
    // 与 packages/pet-spec/src/runtime-config.ts 的 CLICK_REACTIONS 保持一致，新增状态需两处同步。
    : ["cheer", "look_left", "rise", "interact", "crouch", "land", "greet"];
  return list.filter((s) => !!state.config.animations[s]);
}

// 包级点击规则交给宿主求值：命中后宿主已经发动作/气泡/任务，本地点播必须让位。
async function reportClickToHost(stateName) {
  try {
    if (!window.petAPI || typeof window.petAPI.reportPetClick !== "function") return false;
    const r = await window.petAPI.reportPetClick(stateName);
    return !!(r && r.handled);
  } catch { return false; }
}

export function pushVel(dx, dy) {
  const t = performance.now();
  state.velSamples.push({ t, dx, dy });
  while (state.velSamples.length > 1 && t - state.velSamples[0].t > 90) state.velSamples.shift();
}

export function releaseVel() {
  if (!state.velSamples.length) return { vx: 0, vy: 0 };
  const t = performance.now();
  let sw = 0, sx = 0, sy = 0;
  for (const s of state.velSamples) {
    const age = t - s.t;
    if (age > 140) continue;                       // 太久之前的样本不参与
    const w = 1 / (1 + age / 45);                  // 越近权重越高
    sw += w; sx += s.dx * w; sy += s.dy * w;
  }
  if (!sw) return { vx: 0, vy: 0 };
  return { vx: sx / sw, vy: sy / sw };
}

// 松手事件可能被原生右键菜单或窗口外松开吞掉。鼠标真实按键位（buttons）
// 已说明左键抬起时，必须立刻退出按压/拖动，否则宠物会继续黏着光标走。
export function abortPress() {
  state.pressing = false;
  state.moved = false;
  clearTimeout(state.longPressTimer);
  state.velSamples.length = 0;
  state.AWARE.charged = false;
  state.stageEl.classList.remove("pressed");
  document.body.classList.remove("dragging");
  if (state.P.dragging) {
    if (state.P.dragging) feelWarm("drag");   // 被抱过：记性暖一点
    state.P.dragging = false;
    state.P.bouncing = false;
    state.P.vx = state.P.vy = 0;
    state.P.tx = state.P.x; state.P.ty = state.P.y;
    state.P.groundY = state.P.y;
    setState("idle", { silent: true });
  }
}

export function applyConfigPatch(payload) {
  if (!payload || !payload.config) return;
  // boot 的 fetch 窗口内到达的 patch 不能丢：先暂存，config 就绪后补应用。
  if (!state.config) { state.pendingConfigPatch = payload; return; }
  const next = payload.config;
  if (payload.info) state.packInfo = payload.info;
  for (const [st, anim] of Object.entries(next.animations || {})) {
    const cur = state.config.animations[st];
    if (!cur || !anim) continue;
    if (typeof anim.fps === "number") cur.fps = anim.fps;
    if (typeof anim.loop === "boolean") cur.loop = anim.loop;
    if (typeof anim.priority === "number") cur.priority = anim.priority;
  }
  // 可覆盖键的唯一真源是 pet-spec：config.json 携带 patchableKeys，渲染器不再维护第二份清单。
  // 字段存在即采用（显式 [] 也会真正禁掉全部可覆盖键）；patch 自带的新清单优先于 boot 配置；
  // 只有旧配置没有该字段时才回退到静态兜底。
  const fromNext = Array.isArray(next.patchableKeys) ? next.patchableKeys : null;
  const fromConfig = Array.isArray(state.config.patchableKeys) ? state.config.patchableKeys : null;
  const ALLOWED = fromNext ?? fromConfig ?? PATCHABLE_FALLBACK;
  state.config.behaviors = state.config.behaviors || {};
  for (const key of ALLOWED) {
    if (next.behaviors && next.behaviors[key] !== undefined) state.config.behaviors[key] = next.behaviors[key];
  }
  if (next.bubble) state.config.bubble = next.bubble;
  // 情境切进来把闲聊气泡关掉时，解释一次；否则用户只会觉得小羯突然哑了。
  if (next.bubble && next.bubble.enabled === false && !state.quiet && !state.GATE && !state.bubblePauseExplained) {
    state.bubblePauseExplained = true;
    try { sessionStorage.setItem("bubblePauseExplained", "1"); } catch { /* 忽略 */ }
    setTimeout(() => speak(
      "专注模式：我先安静陪着，重要提醒照样会响",
      { priority: "idle", force: true, instant: true }), 600);
  }
  if (Array.isArray(next.actions)) state.config.actions = next.actions;
  if (next.ring && typeof next.ring === "object") state.config.ring = next.ring;
  // 称呼：运行时配置始终带 petName/petAddress（address 可为空串）。空串也要写回，
  // 否则用户清除覆盖后渲染器还留着旧称呼。
  if (typeof next.petName === "string" && next.petName) state.config.petName = next.petName;
  if (typeof next.petAddress === "string") state.config.petAddress = next.petAddress;
  if (typeof next.version === "number") state.config.version = next.version;
  if (typeof next.language === "string" && next.language !== state.config.language) {
    state.config.language = next.language;
    void reloadPersonaLines();
  }
  // 让 aware/tech 的运行开关跟随新配置重新计算（例如情境关闭 aware）
  if (state.lastSettings) applySettings(state.lastSettings);
}

export function applySettings(s) {
  if (!s) return;
  state.lastSettings = s;
  state.sys = { monitor: s.monitor !== false, hud: !!s.hud };
  state.quiet = !!s.quiet;
  state.roamOn = s.roam !== false;
  state.threeDOn = s.threeD !== false;
  state.microOn = s.micro !== false;
  state.awareOn = s.aware !== false && (wantCfg("aware").enabled !== false);
  state.techOn = s.tech !== false && (wantCfg("tech").enabled !== false);
  if (!state.roamOn && state.state === "walk") { markApproachInterrupted(); setState("idle", { silent: true }); state.ROAM.target = null; state.P.tx = state.P.x; state.P.ty = state.P.y; }
  if (!state.sys.hud) state.hudEl.classList.remove("show");
  if (!state.sys.monitor) state.busyDot.classList.remove("on");
  state.ringOnDoubleClick = s.ringOnDoubleClick !== false;
  // v31：托盘点「鼠标穿透」当场生效，不再要重启应用
  setClickThrough(!!s.clickThrough);
  // 天气效果开关已迁到内置插件；渲染器只按 reducedMotion 决定是否绘制粒子。
  state.weatherFX.setEnabled(!state.reducedMotion);
}

function adoptWorkArea(area) {
  if (!area) return;
  const cur = state.P.work;
  if (cur && cur.x === area.x && cur.y === area.y
    && cur.width === area.width && cur.height === area.height) return;
  state.P.work = area;
  const vp = state.kernel && state.kernel.capabilities && state.kernel.capabilities.get("viewport");
  if (vp) vp.work = area;
}

export function bindUi() {

  document.addEventListener("mousedown", (e) => {
    // 只响应普通左键：右键（以及 macOS 的 Ctrl+单击）走 contextmenu 开星环，
    // 不能进入按压/拖动，否则随后的 mouseup 被吞时 pressing 会卡住。
    if (e.button !== 0 || e.ctrlKey) return;
    // 可见气泡与 band 空白不是宠物身体；按钮/滚动正文的事件已在气泡层拦截。
    if (hitBubbleRegion(e.clientX, e.clientY)) return;
    if (state.RING && (state.RING.open || state.RING.phase === "closing")) {
      // 收拢中：窗口仍是开花尺寸、petWorld 的 offset 也还在。此时若让点击继续走 pet-down 的
      // dismissBubble，它会把 petWorld 复位成整窗（放大）并清空 viewport.lastAck；下一帧 viewport
      // 的 moveTo 又会把仍是开花尺寸的窗口搬回基础坐标（位置偏移）。收拢的 ~330ms 内整次点击忽略，
      // 等 closeRing 自己收完（隐藏 → 缩窗 → 复位）。
      if (!state.RING.open) return;
      if (hitRingAt(e.clientX, e.clientY)) return;
      // 多击序列里的后续点击（detail ≥ 3）不是新的一次「点本体收环」：双击（detail=2）开环后
      // 用户继续连点时若立刻收环，窗口只剩「开花一瞬间」——把这一次点击整个忽略（不按压 / 不计成本 / 不轮播）。
      // 新的一次单击（detail=1）或再次双击仍按设计收环。
      if (e.detail >= 3) return;
      state.ringBodyDown = true;
    }
    uiEvent("click");
    dismissBubble({ reason: "pet-down" });
    // 用户一碰就打断 AI 驱动：交互优先级最高，插件会收到 interrupted。
    if (clearDrive) clearDrive("user");
    state.pressing = true; state.moved = false;
    state.AWARE.charged = false;
    state.lastPos = { x: e.screenX, y: e.screenY };
    spawnRipple(e);
    // 长按蓄力：按住不动 620ms 会先蹲下，松手时真的蹦一下（走物理引擎）
    clearTimeout(state.longPressTimer);
    state.longPressTimer = setTimeout(() => {
      if (!state.pressing || state.moved || !state.awareOn || state.reducedMotion) return;
      // 环开着时禁用长按蓄力，避免在光环上蹲下说「蓄力中」。
      if (state.RING && state.RING.open && ringOpenPointerAction("longpress") === "ignore") return;
      if (state.chatBeat) { state.poke = Math.max(state.poke, 0.4); return; }
      state.AWARE.charged = true;
      state.poke = 0.55;
      noteLocal("press", "crouch");   // 长按蓄力：本地微反应，只记账不写 Mind
      setState("crouch", { silent: true });
      spawnFx("dot", 3);
      if (!state.quiet) speak("……蓄力中", { priority: "interaction", force: true });
      logAware("longpress");
    }, wantCfg("aware").longPressMs || 620);
    if (state.clickThroughOn) {
      window.petAPI.applyClickThrough(false);
      state.lastHit = true;
    }
    if (state.P.ready) {
      state.P.bouncing = false;
      state.P.tx = state.P.x; state.P.ty = state.P.y;
      state.P.mouseVx = state.P.mouseVy = 0;
    }
    pauseRoam(performance.now(), (roamCfg().pauseAfterInteractMs || 6000));
    state.stageEl.classList.add("pressed");
    // v20 即时触感：按下这一刻就给一个轻微压缩，不等 250ms 的双击判定窗口。
    // 250ms 后才切动作 / 出气泡（避开双击），但「按到了」的反馈必须是零延迟的。
    if (state.P.ready) { state.squash = Math.max(state.squash, 0.24); state.pressSquash = state.squash; }
  });

  window.addEventListener("mousemove", (e) => {
    if (!state.pressing) return;
    // 左键已在窗口外或菜单里松开：buttons 是真实按键位，不能等一个永远不来的 mouseup。
    if (!(e.buttons & 1)) { abortPress(); return; }
    const dx = e.screenX - state.lastPos.x, dy = e.screenY - state.lastPos.y;
    if (!state.moved && Math.hypot(dx, dy) > state.DRAG_THRESHOLD) {
      state.moved = true;
      // 拖动开始不关环：环保持打开并随身体钉住，避免 closeRing 的异步收窗对打。
      state.P.dragging = true;
      if (state.DRIVES.approachActive) markApproachInterrupted();
      cancelActive("drag");   // 用户主动打断：正在播的动作记 cancelled，不是 interrupted
      if (canInterrupt(state.state, "drag")) setState("drag", { silent: true });
      document.body.classList.add("dragging");
    }
    if (state.moved) {
      let tx = state.P.tx + dx, ty = state.P.ty + dy;
      const wa = pickWorkArea(state.displayAreas,
        { x: tx + state.P.w / 2, y: ty + state.P.h / 2 }, state.P.work);
      if (wa) {
        adoptWorkArea(wa);
        const c = clampPetTarget(tx, ty, wa, state.P.w, state.P.h);
        tx = c.x; ty = c.y;
      }
      state.P.tx = tx; state.P.ty = ty;
      state.P.mouseVx = dx; state.P.mouseVy = dy;
      pushVel(dx, dy);                 // v20：为松手抛掷保留速度历史
      state.dragVel = Math.max(-14, Math.min(14, dx * 0.8));
      // 拖动方向也参与朝向判定：往右拖就让角色朝右
      if (Math.abs(dx) > 1.2) state.walkDir = dx > 0 ? 1 : -1;
      state.lastPos = { x: e.screenX, y: e.screenY };
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (e.button !== 0) return;
    if (!state.pressing) return;
    state.pressing = false;
    clearTimeout(state.longPressTimer);
    state.stageEl.classList.remove("pressed");
    document.body.classList.remove("dragging");
    if (state.clickThroughOn) state.lastHit = null;
    if (state.moved) {
      // 拖拽/抛掷不计交互成本：它不是「戳」，过刺激只针对点击；mousedown 也不再重复记账。
      uiEvent("throw");
      state.P.dragging = false;
      // v20：用最近 90ms 的时间加权速度抛掷。停住再松手 → 样本衰减，不会乱飞；
      // 持续甩动 → 拿到真实甩速，抛物线完整。最后再限幅防止极端值弹飞出屏。
      const rv = releaseVel();
      state.P.vx = clamp(state.P.vx * 0.5 + rv.vx * 1.05, -22, 22);
      state.P.vy = clamp(state.P.vy * 0.5 + rv.vy * 1.05, -22, 22) - 7;   // 上抛初速度 → 可见抛物线
      state.lastToss = { vx: Math.round(state.P.vx * 100) / 100, vy: Math.round(state.P.vy * 100) / 100,
                   samples: state.velSamples.length, last: state.P.mouseVx };
      state.velSamples.length = 0;
      state.P.groundY = state.P.y;
      state.P.bouncing = true;
      state.P.tx = state.P.x; state.P.ty = state.P.y;
      state.poke = 0.5;
      setState("drop", { silent: true });
      // 真正进入抛出/弹跳后再关环，开花窗不再跟抛物线对打。
      if (state.RING && state.RING.open && ringOpenPointerAction("toss") === "close") {
        void closeRing({ skipCooldown: true });
      }
    } else {
      clearTimeout(state.longPressTimer);
      if (state.AWARE.charged) {
        // 长按松手：蓄力释放成一次真实起跳（重力 / 弹跳 / 阻尼全走物理引擎）
        state.AWARE.charged = false;
        if (state.chatBeat) { state.poke = Math.max(state.poke, 0.45); return; }
        setState("cheer", { silent: true });
        spawnFx("star", 6);
        if (!state.quiet) speak("嘿！", { priority: "interaction", force: true });
        state.poke = 0.8;
        state.P.vx = 0; state.P.vy = -6.5; state.P.groundY = state.P.y; state.P.bouncing = true;
        state.P.tx = state.P.x; state.P.ty = state.P.y;
        noteInteract(performance.now(), "hold");
        pauseRoam(performance.now(), 3000);
      } else {
        setTimeout(async () => {
          // v21：双击抑制——250ms 内发生过双击，说明这次 mouseup 是双击的一环，
          // 跳过单击反应，别把刚进入的 sleep 切走。窗口给到 700ms：系统繁忙时这个
          // 250ms 定时器实测会被推迟到 400ms 之后（门禁 dblclick-sleep 偶发 at=sleep/
          // after400ms=greet），留 ~2.8× 余量不影响正常单击手感。
          if (performance.now() - state.lastDblClickAt < 700) return;
          if (state.ringBodyDown || performance.now() - (state.ringClosedAt || 0) < 400) {
            state.ringBodyDown = false;
            if (state.RING && state.RING.open) void closeRing({ skipCooldown: true });
            return;
          }
          // 连点先烦：计数放在状态判断之前——点在被冻住的动作上也算「一直戳」。
          // 烦躁期内不抬心情，只别过脸/短拒；过刺激台词走 speak（duringChat）。
          if (noteOverstim(performance.now())) { refuseOverstim(performance.now()); return; }
          if (state.state === "drag" || state.state === "drop") return;
          // 对话中普通单击不进欢呼轮播、不强制开口，只留一点轻触。
          if (state.chatBeat) { state.poke = Math.max(state.poke, 0.35); return; }
          state.poke = 1;
          noteInteract(performance.now(), "click");
          // 包级互动规则：宿主按 scene/weather/state 求值，命中后由宿主负责这一次回应。
          // 命中还继续跑本地点播轮播的话，同一击会产出两条 ActionResult、两套反馈。
          const clickedState = state.state;
          if (await reportClickToHost(clickedState)) { pickMicro(performance.now(), true); return; }
          if (state.state === "sleep") setState("greet");
          else if (canInterrupt(state.state, "interact")) {
            // 点击反应轮播：池子由目录生成；动作没写台词就只动身体，不再句句开口。
            const pool = clickReactions();
            if (pool.length) {
              const rs = pool[state.clickCycle++ % pool.length];
              const catalog = Array.isArray(state.config.actions) ? state.config.actions : [];
              const action = catalog.find((a) => Array.isArray(a.states) && a.states.includes(rs));
              // 目录动作必须走 playAction：只有它会设置 playingActionId 并安排 loop 收尾。
              // 旧路径 setState(rs) 对 DLC 的 loop 动作会停在最后一帧（同一个动作从星环点却能回 idle）。
              let played = true;
              if (action) {
                // 点击也走唯一的 act()：显式 source=user，结果/反馈只记一次；
                // 交互成本仍由上面的 noteInteract 负责，二者不互相重复。
                const r = act({
                  source: "user", kind: "play", actionHint: action.id,
                  state: rs, explicit: true, silent: true, instant: true,
                });
                played = !!r.ok;
              } else {
                setState(rs, { silent: true });
              }
              if (!played) { pickMicro(performance.now(), true); return; }
              const arr = action
                ? ((action.lines && action.lines[rs]) || [])
                : (state.lines[rs] || []);   // 旧包没有目录：回退 persona 台词
              if (arr.length && !state.quiet) speak(pick(arr), { priority: "interaction" });
              pickMicro(performance.now(), true);
            }
          }
        }, 250);
        pauseRoam(performance.now(), 2500);
      }
    }
  });

  // 滚轮：向上「充能」、向下「低功耗」，是纯本地交互，不打扰主进程
  document.addEventListener("wheel", (e) => {
    if (state.bubbleEl && e.target instanceof Node && state.bubbleEl.contains(e.target)) return;
    if (state.RING && state.RING.open) return;
    if (state.reducedMotion || !state.awareOn) return;
    const now = performance.now();
    if (now - state.AWARE.lastWheelAt < (wantCfg("aware").wheelCooldownMs || 300)) return;
    state.AWARE.lastWheelAt = now;
    uiEvent("wheel");
    const up = e.deltaY < 0;
    noteLocal("wheel", up ? "rise" : "sink");   // 滚轮：本地微反应，只记账
    setState(up ? "rise" : "sink", { silent: true });
    spawnFx(up ? "star" : "dot", 3);
    if (!state.quiet) speak(up ? "能量上调，收到" : "进入低功耗模式", { priority: "interaction", force: true });
    noteInteract(now, "wheel");
    pauseRoam(now, 2600);
    logAware(up ? "wheel-up" : "wheel-down");
  }, { passive: true });

  document.addEventListener("dblclick", (e) => {
    if (hitBubbleRegion(e.clientX, e.clientY)) return;
    uiEvent("dblclick");
    state.lastDblClickAt = performance.now();   // v21：抑制紧随的单击残留回调
    if (state.ringOnDoubleClick !== false) {
      toggleRingByGesture();
      return;
    }
    setState(state.state === "sleep" ? "greet" : "sleep");
  });

  // v31：所有设置统一走 settings:changed 这一条真源。
  // 原来 click-through-changed / quiet-changed 在 main 侧根本没有发送方：
  // preload 暴露了、renderer 也监听了，看着像接好了，其实托盘点开关永远不生效（只有重启才生效）。
  window.petAPI.getSettings().then(applySettings);

  window.petAPI.onSettingsChanged(applySettings);

  window.petAPI.onConfigPatch?.((payload) => applyConfigPatch(payload));

  window.petAPI.onPackChanged?.((info) => { state.packInfo = info; });

  window.petAPI.onSysStats(onSysStats);

  // 参数名不能用 state：会遮蔽模块导入的 store（重构时踩过）。
  window.petAPI.onWeatherState?.((payload) => state.weatherFX.setWeather(payload));

  window.petAPI.onSkinHotswap?.((payload) => { void hotSwapSkin(payload); });

  window.petAPI.onPetSleep(() => setState(state.state === "sleep" ? "idle" : "sleep"));

  window.petAPI.onPetGreet(() => setState("greet"));
}