// ai/tools.js — 给模型看的工具定义；与 docs/agent/tools.json 由测试守门。
// 工具名用下划线（OpenAI/多数模型要求 ^[a-zA-Z0-9_-]+$），插件里映射回 ctx.pet.*。
"use strict";

const fn = (name, description, properties, required) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties, ...(required ? { required } : {}) },
  },
});

const PET_TOOLS = [
  fn("pet_move", "让宠物移动到屏幕坐标", {
    x: { type: "number" },
    y: { type: "number" },
  }, ["x", "y"]),
  fn("pet_follow", "开启/关闭跟随光标", {
    target: { type: "string", enum: ["cursor"] },
    distance: { type: "number" },
    on: { type: "boolean" },
  }),
  fn("pet_wander", "设置自主漫游强度（0 静止，1 最活跃）", {
    intensity: { type: "number" },
    on: { type: "boolean" },
  }),
  fn("pet_pose", "播放指定动画状态", {
    state: { type: "string" },
  }, ["state"]),
  fn("pet_interact", "触发包级互动规则", {
    type: { type: "string", enum: ["click", "custom"] },
  }, ["type"]),
  fn("pet_say", "让宠物气泡说话（简短一句）", {
    text: { type: "string" },
    tone: { type: "string", enum: ["calm", "curious", "warn"] },
  }, ["text"]),
  fn("pet_query", "读取宠物位置、状态、屏幕与光标", {}),
];

module.exports = { PET_TOOLS };
