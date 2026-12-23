// agent/host.js — Agent 通道装配：宠物驱动、动作路由、本机 socket、授权状态。
// main.js 只保留装配与 start/dispose；策略、生命周期与授权读写都在这里。
"use strict";
const path = require("path");
const { createPetDrive } = require("../pets/drive.js");
const { createActions } = require("./actions.js");
const { createBridge } = require("./bridge.js");
const permissions = require("./permissions.js");

function createAgentHost(deps) {
  // deps: { app, screen, log, emit, getWin, getState, say(text, tone), interact(kind) }
  const udir = deps.app.getPath("userData");
  const permissionsFile = path.join(udir, "agent", "permissions.json");
  const socketPath = process.platform === "win32"
    ? "\\\\.\\pipe\\xpet-agent"
    : path.join(udir, "agent.sock");

  const petDrive = createPetDrive({
    getWin: deps.getWin,
    getPetRect: deps.getPetRect,
    screen: deps.screen,
    getState: deps.getState,
    getStates: () => {
      try {
        const context = deps.getContext ? deps.getContext() : null;
        return context && Array.isArray(context.states) ? context.states : [];
      } catch { return []; }
    },
    getActions: () => {
      try {
        const context = deps.getContext ? deps.getContext() : null;
        return context && Array.isArray(context.actions) ? context.actions : [];
      } catch { return []; }
    },
    log: deps.log,
    say: (text, tone, opts) => deps.say(text, tone, opts),
    interact: (kind) => deps.interact(kind === "click" ? undefined : kind),
    onDriveState: (payload) => {
      if (payload && payload.status === "interrupted") {
        deps.emit("agent", "pet.drive", { mode: payload.mode || "none" });
      }
    },
  });

  const actions = createActions({
    getDrive: () => petDrive,
    permissionsFile,
    say: (text, opts) => deps.say(text, opts.tone),
    interact: (kind) => deps.interact(kind === "click" ? undefined : kind),
    emit: deps.emit,
  });

  const bridge = createBridge({
    socketPath,
    log: deps.log,
    handler: (req) => {
      if (!req || typeof req.tool !== "string") {
        return { ok: false, code: "E_ARGS", message: "缺少 tool" };
      }
      return actions.run(req.tool, req.params);
    },
  });

  function status() {
    const cfg = permissions.load(permissionsFile);
    return {
      socket: socketPath,
      running: bridge.running,
      scopes: cfg.scopes,
      updatedAt: cfg.updatedAt,
    };
  }

  function setScopes(next) {
    const cfg = permissions.save(permissionsFile, next && typeof next === "object" ? next : {});
    deps.log(`[agent] scopes 更新 ${JSON.stringify(cfg.scopes)}`);
    return status();
  }

  return {
    // 渲染器回执（arrived/interrupted/denied）要回到同一个 drive 实例，
    // 否则 interrupted 不会停止 follow 循环，driving 状态也永远是 issued。
    petDrive,
    petControl: {
      // 感知快照 = 行为状态 + 场景/情绪/天气/人格；插件据此拼对话上下文。
      query: () => {
        const base = petDrive.query();
        let out = base;
        try {
          const extra = deps.getContext ? deps.getContext() : null;
          if (extra) out = { ...base, ...extra };
        } catch (e) {
          deps.log(`[agent] 感知上下文失败：${e.message}`);
        }
        // B0.1：pet_query 自动带出身体感知（digest + detail；不含 internal）。
        try {
          const body = typeof deps.getBody === "function" ? deps.getBody() : deps.getBody;
          if (body && typeof body.detailView === "function") out = { ...out, body: body.detailView() };
        } catch (e) {
          deps.log(`[agent] 身体感知失败：${e.message}`);
        }
        return out;
      },
      command: (cmd) => petDrive.command(cmd),
      on: (event, cb) => petDrive.on(event, cb),
    },
    status,
    setScopes,
    start: () => bridge.start().catch((e) => deps.log(`[agent] socket 启动失败：${e.message}`)),
    dispose: () => { bridge.stop(); petDrive.destroy(); },
  };
}

module.exports = { createAgentHost };
