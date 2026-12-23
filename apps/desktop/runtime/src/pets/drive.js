// pets/drive.js — 单只宠物的行为指令路由：校验、限流、下发、跟随循环、感知快照。
// 渲染器不判断光标也不做节奏，所有策略都在这里；这样插件沙箱只发意图，宿主负责礼貌与预算。
"use strict";

const MAX_CMDS_PER_SEC = 10;
const FOLLOW_TICK_MS = 100;
const FOLLOW_GAP_PX = 40;

/** 参数校验：全部返回 {ok:false, code} 而不是抛异常，调用方（socket/插件）直接回包。 */
function createPetDrive(deps) {
  // deps: { getWin, screen, getState, log, say(text, tone), onDriveState? }
  let tokens = MAX_CMDS_PER_SEC;
  let lastRefill = Date.now();
  let follow = null;                 // { target, distance, timer }
  let lastDrive = { mode: null, status: "idle", at: 0 };
  let lastInteract = null;           // 最近一次互动（与移动回执分开，不被 arrived 覆盖）
  const subs = new Map();            // event -> Set<fn>

  const send = (cmd) => {
    const win = deps.getWin();
    if (!win || win.isDestroyed()) return false;
    win.webContents.send("pet:drive", cmd);
    return true;
  };

  const refill = () => {
    const now = Date.now();
    const add = Math.floor((now - lastRefill) / 100);
    if (add > 0) {
      tokens = Math.min(MAX_CMDS_PER_SEC, tokens + add);
      lastRefill = now;
    }
  };
  const takeToken = () => {
    refill();
    if (tokens <= 0) return false;
    tokens -= 1;
    return true;
  };

  const cursorPoint = () => {
    try { return deps.screen.getCursorScreenPoint(); } catch { return null; }
  };

  function stopFollow() {
    if (follow && follow.timer) clearInterval(follow.timer);
    follow = null;
  }

  function emit(action) {
    const set = subs.get(action);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn({ action, at: Date.now() }); } catch (e) { deps.log(`[drive] 订阅回调异常：${e.message}`); }
    }
  }

  function command(cmd) {
    if (!cmd || typeof cmd !== "object") return { ok: false, code: "E_ARGS" };
    if (cmd.type === "follow" && cmd.on === false) {
      stopFollow();
      send({ type: "stop" });
      return { ok: true };
    }
    // 说话是气泡，不是移动指令：不进渲染器 drive 通道，也不消耗行为令牌。
    if (cmd.type === "say") {
      const text = String(cmd.text || "").trim().slice(0, 200);
      if (!text) return { ok: false, code: "E_ARGS" };
      if (typeof deps.say !== "function") return { ok: false, code: "E_SAY_UNAVAILABLE" };
      deps.say(text, cmd.tone || "calm", { panel: cmd.panel === true, kind: "reply" });
      return { ok: true };
    }
    if (!takeToken()) return { ok: false, code: "E_PET_RATE" };

    // 互动与 socket 的 pet.interact 共用同一宿主回调，不再让伴聊工具落到 E_TOOL_UNKNOWN。
    if (cmd.type === "interact") {
      const kind = typeof cmd.kind === "string" && cmd.kind ? cmd.kind : "click";
      if (typeof deps.interact !== "function") return { ok: false, code: "E_INTERACT_UNAVAILABLE" };
      let matched = true;
      try { matched = deps.interact(kind); } catch (e) {
        deps.log(`[drive] interact 失败：${e.message}`);
        return { ok: false, code: "E_INTERACT" };
      }
      const at = Date.now();
      // 无规则也记「尝试」：lastInteract 是最近一次互动请求（不是成功回执），gate/面板据此能看到试过。
      const noRule = matched === false;
      lastDrive = { mode: "interact", status: noRule ? "no-rule" : "issued", at };
      lastInteract = { kind, at };
      if (noRule) {
        return { ok: false, code: "no-rule", message: "没有匹配当前场景/状态的互动规则，没有执行互动。" };
      }
      return { ok: true };
    }

    if (cmd.type === "move") {
      if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) return { ok: false, code: "E_ARGS" };
      stopFollow();
      if (!send({ type: "move", x: cmd.x, y: cmd.y })) return { ok: false, code: "E_APP_NOT_READY" };
      lastDrive = { mode: "move", status: "issued", at: Date.now() };
      return { ok: true };
    }
    if (cmd.type === "follow") {
      if (cmd.target !== "cursor") return { ok: false, code: "E_ARGS" };
      const distance = Number.isFinite(cmd.distance) ? cmd.distance : FOLLOW_GAP_PX;
      stopFollow();
      const tick = () => {
        const p = cursorPoint();
        if (!p) return;
        send({ type: "follow", x: p.x, y: p.y - distance });
      };
      follow = { target: "cursor", distance, timer: setInterval(tick, FOLLOW_TICK_MS) };
      tick();
      lastDrive = { mode: "follow", status: "issued", at: Date.now() };
      return { ok: true };
    }
    if (cmd.type === "wander") {
      stopFollow();
      send({ type: "wander", on: cmd.on !== false, intensity: cmd.intensity });
      lastDrive = { mode: "wander", status: "issued", at: Date.now() };
      return { ok: true };
    }
    if (cmd.type === "pose") {
      if (typeof cmd.state !== "string" || !cmd.state) return { ok: false, code: "E_ARGS" };
      const allowed = typeof deps.getStates === "function" ? deps.getStates() : [];
      if (Array.isArray(allowed) && allowed.length && !allowed.includes(cmd.state)) {
        return { ok: false, code: "E_ARGS", message: "未知动画状态" };
      }
      if (!send({ type: "pose", state: cmd.state })) return { ok: false, code: "E_APP_NOT_READY" };
      return { ok: true };
    }
    return { ok: false, code: "E_TOOL_UNKNOWN" };
  }

  function query() {
    const win = deps.getWin();
    let bounds = null;
    if (win && !win.isDestroyed()) {
      try { bounds = (deps.getPetRect && deps.getPetRect()) || win.getBounds(); } catch { bounds = null; }
    }
    const cursor = cursorPoint();
    let display = null;
    try {
      const point = bounds ? { x: bounds.x, y: bounds.y } : cursor;
      const d = deps.screen.getDisplayMatching({
        x: point.x, y: point.y, width: 1, height: 1,
      });
      display = { id: d.id, bounds: d.bounds, workArea: d.workArea };
    } catch { /* 无屏幕信息时返回 null，不影响其他字段 */ }
    return {
      pos: bounds ? { x: bounds.x, y: bounds.y } : null,
      size: bounds ? { w: bounds.width, h: bounds.height } : null,
      state: deps.getState() || "idle",
      display,
      cursor: cursor ? { x: cursor.x, y: cursor.y } : null,
      frontWindow: null, // M4 接前台窗口感知
      peers: [],         // M3 接多宠物
      driving: lastDrive,
      lastInteract,
      // 可播放状态与动作目录：来自运行时有效配置，含已启用 DLC（动态，不写死）。
      states: deps.getStates ? deps.getStates() : [],
      actions: deps.getActions ? deps.getActions() : [],
    };
  }

  /** 渲染器上报 arrived / interrupted / accepted。 */
  function driveState(payload) {
    if (!payload || typeof payload !== "object") return;
    const status = typeof payload.status === "string" ? payload.status : "unknown";
    lastDrive = { mode: payload.mode || null, status, at: Date.now() };
    if (status === "interrupted") stopFollow();
    if (status === "arrived") emit("arrived");
    if (status === "interrupted") emit("interrupted");
    if (deps.onDriveState) deps.onDriveState(payload);
  }

  function on(event, cb) {
    if (typeof event !== "string" || typeof cb !== "function") return;
    if (!subs.has(event)) subs.set(event, new Set());
    subs.get(event).add(cb);
  }

  function destroy() {
    stopFollow();
    subs.clear();
  }

  return { command, query, driveState, on, destroy, get lastDrive() { return lastDrive; } };
}

module.exports = { createPetDrive };
