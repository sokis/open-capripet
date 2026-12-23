// ai/toolset.js — 宠物 8（含 B0.3 pet_play_action）+ 记忆 2 个工具的装配（从 ai/session.js 拆出，便于 session 保持 <800 行）。
// 元数据只来自 bot/tool-contracts.js；执行闭包仍是这里的 petControl / memory 调用。
"use strict";
const { toolContract } = require("../bot/tool-contracts.js");
const { isThreadAddRequest, isThreadCloseRequest, attentionOf } = require("../companion/policy.js");

function parseAt(value) {
  const s = String(value == null ? "" : value).trim();
  if (!s) return NaN;
  const n = Date.parse(s);
  return Number.isFinite(n) ? n : NaN;
}

/** bot_thread：只允许主聊天来源；add / close 必须对得上本轮用户原话里的明确意图。 */
function threadTool(memory, p, run) {
  if (!run || run.originKey !== "chat") return { ok: false, code: "E_TOOL_ORIGIN", message: "后续事项只能在主聊天里管理。" };
  const action = String((p && p.action) || "");
  const userText = String(run.userText || "");
  if (action === "add") {
    if (!isThreadAddRequest(userText)) {
      return { ok: false, code: "E_THREAD_CONFIRM_REQUIRED", message: "用户这一轮没有明确要求之后跟进。可以改用 propose 生成待确认提议。" };
    }
    const ts = parseAt(p.followUpAt);
    if (!Number.isFinite(ts)) return { ok: false, code: "E_THREAD_TIME", message: "followUpAt 必须是 ISO 8601 绝对时间；时间不明确就先问用户。" };
    const r = memory.addThread({ text: p.text, followUpAt: ts, source: "user" });
    if (!r.ok) return { ok: false, code: r.error || "E_THREAD" };
    return { ok: true, thread: { id: r.thread.id, text: r.thread.text, followUpAt: r.thread.followUpAt },
      ...(r.duplicate ? { duplicate: true } : {}), note: "已记下这件后续事项。" };
  }
  if (action === "propose") {
    const ts = parseAt(p.followUpAt);
    if (!Number.isFinite(ts)) return { ok: false, code: "E_THREAD_TIME", message: "followUpAt 必须是 ISO 8601 绝对时间；时间不明确就先问用户。" };
    const r = memory.propose({ type: "thread", text: p.text, followUpAt: ts });
    if (!r.ok) return { ok: false, code: r.error || "E_PROPOSAL" };
    return { ok: true, pending: true, proposalId: (r.proposal && r.proposal.id) || "", note: "已生成提议，等用户确认后才会保存。" };
  }
  if (action === "complete" || action === "dismiss") {
    if (!isThreadCloseRequest(userText)) {
      return { ok: false, code: "E_THREAD_CONFIRM_REQUIRED", message: "用户这一轮没有明确要求关闭这件后续事项。" };
    }
    const id = String((p && p.id) || "");
    const found = memory.threads().find((x) => x.id === id);
    if (!found) return { ok: false, code: "E_THREAD_NOT_FOUND", message: "找不到这个 Thread id；只能用上下文里出现过的 id。" };
    const r = memory.closeThread(id, action === "complete" ? "completed" : "dismissed");
    if (!r.ok) return { ok: false, code: r.error || "E_THREAD" };
    return { ok: true, thread: { id: r.thread.id, text: r.thread.text, followUpAt: r.thread.followUpAt, status: r.thread.status } };
  }
  return { ok: false, code: "E_ARGS", message: "action 只能是 add / propose / complete / dismiss" };
}

/** bot_attention：只能用户明确说了才生效，且只限主聊天来源。 */
function attentionTool(memory, p, run) {
  if (!run || run.originKey !== "chat") return { ok: false, code: "E_TOOL_ORIGIN", message: "临时免打扰只能在主聊天里设置。" };
  const action = String((p && p.action) || "");
  const want = attentionOf(String(run.userText || ""));
  if (action === "quiet") {
    if (want !== "quiet") return { ok: false, code: "E_THREAD_CONFIRM_REQUIRED", message: "用户这一轮没有明确要求安静 / 别催；不能替用户开启。" };
    let until = 0;
    if (p.until != null && String(p.until).trim()) {
      until = parseAt(p.until);
      if (!Number.isFinite(until)) return { ok: false, code: "E_THREAD_TIME", message: "until 需要是 ISO 8601 绝对时间。" };
    }
    const r = memory.setQuiet(until || undefined);
    if (!r.ok) return { ok: false, code: r.error || "E_ARGS" };
    return { ok: true, quietUntil: r.attention.quietUntil };
  }
  if (action === "resume") {
    if (want !== "resume") return { ok: false, code: "E_THREAD_CONFIRM_REQUIRED", message: "用户这一轮没有明确要求恢复主动关心。" };
    memory.clearQuiet();
    return { ok: true, quietUntil: 0 };
  }
  return { ok: false, code: "E_ARGS", message: "action 只能是 quiet / resume" };
}

/** 按注册表元数据创建一个 pi-agent 工具；执行闭包由调用方提供。 */
function tool(name, run, parametersOverride) {
  const contract = toolContract(name);
  if (!contract) throw new Error(`未登记的工具契约：${name}`);
  return {
    name: contract.name,
    label: contract.label,
    description: contract.description,
    parameters: parametersOverride || contract.parameters,
    execute: async (_id, params) => {
      try {
        const result = await run(params || {});
        const image = result && result.image && typeof result.image.data === "string"
          && typeof result.image.mimeType === "string" ? result.image : null;
        const details = image
          ? (() => { const { image: _image, ...rest } = result; return rest; })()
          : (result ?? null);
        const content = /** @type {any[]} */ ([{ type: "text", text: JSON.stringify(details) }]);
        if (image) content.push({ type: "image", data: image.data, mimeType: image.mimeType });
        return { content, details };
      } catch (e) {
        const extra = e && e.details && typeof e.details === "object" && !Array.isArray(e.details) ? e.details : {};
        const result = { ...extra, ok: false, code: e && e.code ? e.code : "E_TOOL" };
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: result, isError: true };
      }
    },
  };
}

function buildTools(petControl, counter, memory, getRun, options = {}) {
  const cmd = (payload) => {
    counter.count += 1;
    const result = petControl.command(payload);
    if (result && result.ok !== false && payload.type !== "say") counter.actionTypes.push(payload.type);
    return result;
  };
  let allowedStates = [];
  try {
    const context = petControl.query();
    if (Array.isArray(context.states)) allowedStates = context.states.filter((s) => typeof s === "string" && s);
  } catch { /* 状态列表不可用时由宿主继续校验 */ }
  const poseContract = toolContract("pet_pose");
  const poseState = poseContract.parameters.properties.state;
  const poseParameters = allowedStates.length
    ? { ...poseContract.parameters, properties: { ...poseContract.parameters.properties, state: { ...poseState, enum: allowedStates } } }
    : poseContract.parameters;
  const tools = [
    tool("pet_move", (p) => cmd({ type: "move", x: p.x, y: p.y })),
    tool("pet_follow", (p) => cmd({ type: "follow", target: p.target, distance: p.distance, on: p.on })),
    tool("pet_wander", (p) => cmd({ type: "wander", intensity: p.intensity, on: p.on })),
    tool("pet_pose", (p) => {
      if (allowedStates.length && !allowedStates.includes(p.state)) {
        return { ok: false, code: "E_ARGS", message: "未知动画状态" };
      }
      return cmd({ type: "pose", state: p.state });
    }, poseParameters),
    tool("pet_interact", (p) => cmd({ type: "interact", kind: p.type })),
    tool("pet_say", (p) => {
      const result = cmd({ type: "say", text: p.text, tone: p.tone });
      if (result && result.ok !== false) counter.sayTexts.push(String(p.text || "").trim());
      return result;
    }),
    tool("pet_query", () => (counter.count += 1, petControl.query())),
  ];
  const petPlayAction = options && typeof options.petPlayAction === "function" ? options.petPlayAction : null;
  tools.push(tool("pet_play_action", (p) => {
    if (!petPlayAction) return { ok: false, accepted: false, code: "E_ACTUATOR_UNAVAILABLE", message: "动作入口此刻不可用；请直接文字回答。" };
    return petPlayAction(String((p && p.actionId) || "").trim());
  }));
  const bodyActuator = options && options.bodyActuator;
  tools.push(tool("pet_story", (p) => bodyActuator && typeof bodyActuator.story === "function"
    ? bodyActuator.story(p) : { ok: false, code: "E_ACTUATOR_UNAVAILABLE" }));
  tools.push(tool("pet_extensions", (p) => bodyActuator && typeof bodyActuator.extensions === "function"
    ? bodyActuator.extensions(p) : { ok: false, code: "E_ACTUATOR_UNAVAILABLE" }));
  tools.push(tool("guide_start", (p) => bodyActuator && typeof bodyActuator.guideStart === "function"
    ? bodyActuator.guideStart(String((p && p.id) || "")) : { ok: false, code: "E_GUIDE_UNAVAILABLE" }));
  const capabilitySearch = options && typeof options.capabilitySearch === "function" ? options.capabilitySearch : null;
  tools.push(tool("capability_search", async (p) => {
    if (!capabilitySearch) return { ok: false, code: "E_SURFACE_UNAVAILABLE", message: "能力搜索此刻不可用；请直接文字回答。" };
    return capabilitySearch(p || {});
  }));
  if (memory && typeof memory.propose === "function") {
    const propose = (type, text, kind) => {
      const r = memory.propose({
        type, text, ...(type === "fact" && kind ? { kind } : {}),
      });
      return r && r.ok
        ? { ok: true, pending: true, proposalId: r.proposal && r.proposal.id || "", note: "已生成提议，等用户确认后才会保存。" }
        : { ok: false, code: (r && r.error) || "E_PROPOSAL" };
    };
    tools.push(
      tool("bot_remember", (p) => propose("fact", p.text, p.kind)),
      tool("bot_add_rule", (p) => propose("agreement", p.text)),
    );
    // Thread / Attention 只在记忆 v3 store 上存在；测试用的旧假 memory 没有这两个方法时自动跳过。
    if (typeof memory.addThread === "function" && typeof memory.setQuiet === "function") {
      const runOf = () => (typeof getRun === "function" ? getRun() : null);
      tools.push(tool("bot_thread", (p) => threadTool(memory, p, runOf())));
      tools.push(tool("bot_attention", (p) => attentionTool(memory, p, runOf())));
    }
  }
  return tools;
}

module.exports = { tool, buildTools, threadTool, attentionTool };
