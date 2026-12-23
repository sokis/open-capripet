// runtime/debug-cmds.js — 门禁/调试专用命令（生产路径不触发）。
//
// 这些命令只做两件事：注入一条「一定能被自主选中」的探针动作，以及临时改动作预算。
// 从 assistant.js 抽出来是因为那边贴着 800 行上限，而且它们本来就不属于产品逻辑。
import { state } from "./state.js";

export function handleDebugCmd(c) {
  if (!c || typeof c !== "object") return false;
  if (c.type === "testAction") {
      // 门禁探针：注入一条「一定能被自主选中」的动作（无 when、autonomous、最高权重）。
      // 基础包里能被自主动作选中的都带 when（cheer 要雪、look-away 要风），门禁为了测预算
      // 只能往渲染器塞天气 brief，和 loop-weather-intents 抢同一个动作。有了探针就不用塞了。
      const list = Array.isArray(state.config.actions) ? state.config.actions : [];
      const id = String(c.id || "gate-probe").slice(0, 30);
      state.config.actions = list.filter((a) => a.id !== id).concat([{
        id,
        label: "门禁探针",
        states: [String(c.state || "look_left")],
        // intents 是 selectAction 的硬过滤（没有它 scoreAction 直接返回 0）
        intents: ["play", "seek", "celebrate", "showoff"],
        autonomous: true,
        weight: 1,
        priority: 1,
      }]);
  } else if (c.type === "clearTestActions") {
      const list = Array.isArray(state.config.actions) ? state.config.actions : [];
      state.config.actions = c.id ? list.filter((a) => a.id !== String(c.id)) : list.filter((a) => a.id !== "gate-probe");
  } else if (c.type === "tempo") {
    // 节奏档位：写进 config 后由 frame/behavior 的 scaleMs 立刻生效（下一次空拍就用新值）
    state.config.behaviors = state.config.behaviors || {};
    const t = state.config.behaviors.tempo || {};
    state.config.behaviors.tempo = {
      ...t,
      preset: String(c.preset || "normal"),
      ...(c.seam ? { seam: Number(c.seam) } : {}),
      ...(c.arrive ? { arrive: Number(c.arrive) } : {}),
      ...(c.roam ? { roam: Number(c.roam) } : {}),
    };
  } else if (c.type === "arbiter") {
      // 门禁/调试：改上限、清预算、或把「本小时已演次数」直接填进去（生产路径都不设）
      const A = state.ARBITER;
      if (c.reset) { A.hourLog.length = 0; A.last = null; A.refusals = 0; A.deferred = null; }
      if (Number(c.fill) > 0) { const t = performance.now(); for (let i = 0; i < Math.min(100000, Math.floor(Number(c.fill))); i++) A.hourLog.push(t); }
      A.maxPerHour = (c.maxPerHour === null || c.maxPerHour === undefined)
        ? null : Math.max(1, Math.min(100000, Number(c.maxPerHour) || 1));
  } else if (c.type === "memoryDebug") {
    // 门禁冷/暖对比前清零「记性暖」；生产不设。
    if (c.reset === true) { state.MEMORY.warmth = 0; state.MEMORY.bumps = 0; state.MEMORY.lastAt = 0; }
  } else {
    return false;
  }
  return true;
}
