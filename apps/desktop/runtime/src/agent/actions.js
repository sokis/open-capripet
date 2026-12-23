// agent/actions.js — Agent 可调用的行为动作：参数校验 → 宿主执行 → 审计。
// 只碰宠物行为（pet.*）；配置类写入等 M5 再挂进来。
"use strict";
const permissions = require("./permissions.js");

const PET_TOOLS = [
  "pet.interact",
  "pet.follow",
  "pet.move",
  "pet.pose",
  "pet.query",
  "pet.say",
  "pet.wander",
];
const TOOL_SET = new Set(PET_TOOLS);
const TONES = new Set(["calm", "curious", "warn"]);
const INTERACT_TYPES = new Set(["click", "custom"]);
const SCOPE = "agent.pet.write";

function createActions(deps) {
  // deps: { getDrive, permissionsFile, say(text, opts), interact(type), emit(domain, type, payload) }
  function audit(tool, ok, ms, confirm) {
    try {
      deps.emit("agent", "agent.tool", {
        tool,
        ok: !!ok,
        ms: Math.max(0, Math.round(ms)),
        confirm,
      });
    } catch { /* 审计写失败不影响动作 */ }
  }

  function execute(tool, params) {
    const p = params && typeof params === "object" ? params : {};
    if (tool === "pet.say") {
      const text = typeof p.text === "string" ? p.text.trim() : "";
      if (!text || text.length > 2000) {
        return { ok: false, code: "E_ARGS", message: "text 必须是 1–2000 字符" };
      }
      const tone = TONES.has(p.tone) ? p.tone : "calm";
      deps.say(text, { tone, panel: p.panel === true });
      return { ok: true };
    }

    const drive = deps.getDrive ? deps.getDrive() : null;
    if (!drive) return { ok: false, code: "E_APP_NOT_READY", message: "宠物驱动未就绪" };

    if (tool === "pet.query") return { ok: true, data: drive.query() };

    if (tool === "pet.move") {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        return { ok: false, code: "E_ARGS", message: "x/y 必须是数字" };
      }
      return drive.command({ type: "move", x: p.x, y: p.y });
    }
    if (tool === "pet.follow") {
      if (p.on === false) return drive.command({ type: "follow", target: "cursor", on: false });
      if (p.target !== "cursor") {
        return { ok: false, code: "E_ARGS", message: "target 目前只支持 cursor" };
      }
      const distance = Number.isFinite(p.distance) ? p.distance : undefined;
      if (distance !== undefined && (distance < 0 || distance > 400)) {
        return { ok: false, code: "E_ARGS", message: "distance 必须在 0–400" };
      }
      return drive.command({ type: "follow", target: "cursor", distance, on: true });
    }
    if (tool === "pet.wander") {
      const intensity = Number.isFinite(p.intensity) ? p.intensity : undefined;
      if (intensity !== undefined && (intensity < 0 || intensity > 1)) {
        return { ok: false, code: "E_ARGS", message: "intensity 必须在 0–1" };
      }
      return drive.command({ type: "wander", on: p.on !== false, intensity });
    }
    if (tool === "pet.pose") {
      if (typeof p.state !== "string" || !p.state) {
        return { ok: false, code: "E_ARGS", message: "state 必须是非空字符串" };
      }
      return drive.command({ type: "pose", state: p.state });
    }
    if (tool === "pet.interact") {
      const kind = typeof p.type === "string" ? p.type : "click";
      if (!INTERACT_TYPES.has(kind)) {
        return { ok: false, code: "E_ARGS", message: "type 只支持 click / custom" };
      }
      deps.interact(kind);
      return { ok: true };
    }
    return { ok: false, code: "E_TOOL_UNKNOWN", message: `未知工具：${tool}` };
  }

  function run(tool, params) {
    const t0 = Date.now();
    if (!TOOL_SET.has(tool)) {
      audit(tool, false, Date.now() - t0, "none");
      return { ok: false, code: "E_TOOL_UNKNOWN", message: `未知工具：${tool}` };
    }
    if (tool === "pet.query") {
      const res = execute(tool, params);
      audit(tool, res.ok, Date.now() - t0, "none");
      return res;
    }
    const cfg = permissions.load(deps.permissionsFile);
    if (!permissions.allowed(cfg, SCOPE)) {
      audit(tool, false, Date.now() - t0, "denied");
      return { ok: false, code: "E_PERMISSION_DENIED", message: `未授权 ${SCOPE}` };
    }
    let res;
    try {
      res = execute(tool, params);
    } catch (e) {
      res = { ok: false, code: "E_INTERNAL", message: e && e.message ? e.message : String(e) };
    }
    audit(tool, res.ok !== false, Date.now() - t0, "granted");
    return res;
  }

  return { run, tools: PET_TOOLS };
}

module.exports = { createActions, PET_TOOLS };
