// catalog/features.js — 宿主功能（不是第三方插件）的能力声明。
// 这里的条目进入面板「发现」，默认档位与停用开关也以这里为唯一真源。
// 规则：core 永远启用；其余档位默认值看 defaultEnabled，用户可在发现页覆盖。
"use strict";

const FEATURES = [
  {
    id: "assistant.todo", kind: "feature", category: "助理", name: "待办与快速记录",
    description: "一句话记录/提醒，待办页统一收口；快速输入与到点卡片都从这里走。",
    tier: "core", defaultEnabled: true, toggleable: false, stability: "stable", manage: "todo",
  },
  {
    id: "assistant.reminders", kind: "feature", category: "助理", name: "主动提醒",
    description: "按时间、日程、场景与天气触发提醒；可在通用设置里整体关闭。",
    tier: "default", defaultEnabled: true, toggleable: false, stability: "stable",
    manage: "general", manageLabel: "去设置",
  },
  {
    id: "assistant.rules", kind: "feature", category: "助理", name: "自定义提醒规则",
    description: "按定点时间或间隔创建自己的提醒规则；关掉后规则页与自定义规则停止生效。",
    tier: "opt-in", defaultEnabled: false, toggleable: true, stability: "stable",
    panel: { zone: "settings", id: "rules" }, manage: "rules",
  },
  {
    id: "pet.packs", kind: "feature", category: "宠物", name: "宠物包与皮肤",
    description: "切换宠物包与皮肤；热切换失败会回退上一个可用包。",
    tier: "core", defaultEnabled: true, toggleable: false, stability: "stable", manage: "packs",
  },
  {
    id: "pet.plugins", kind: "feature", category: "宠物", name: "插件管理",
    description: "安装/启用/停用/卸载插件；内置插件也在这里管理。",
    tier: "core", defaultEnabled: true, toggleable: false, stability: "stable", manage: "plugins",
  },
  {
    id: "pet.memory", kind: "feature", category: "宠物", name: "记忆",
    description: "记住你的称呼、偏好和最近话题；关掉后不抽取、不注入 AI 上下文、不做每日问候。",
    tier: "opt-in", defaultEnabled: false, toggleable: true, stability: "stable",
    panel: { zone: "pet", id: "memory" }, manage: "memory",
  },
  {
    id: "pet.stories", kind: "feature", category: "宠物", name: "剧情播放",
    description: "播放宠物包/资料片的剧情步骤；关掉后剧情页与剧情播放入口隐藏。",
    tier: "opt-in", defaultEnabled: false, toggleable: true, stability: "stable",
    panel: { zone: "pet", id: "stories" }, manage: "stories",
  },
  {
    id: "settings.general", kind: "feature", category: "设置", name: "通用设置",
    description: "称呼、提醒、感知、安静模式、节奏、开机自启与数据恢复。",
    tier: "core", defaultEnabled: true, toggleable: false, stability: "stable", manage: "general",
  },
  {
    id: "settings.discover", kind: "feature", category: "设置", name: "发现",
    description: "统一发现功能、插件、资料片、宠物包、皮肤与情境；在这里启用/停用可选能力。",
    tier: "core", defaultEnabled: true, toggleable: false, stability: "stable",
  },
  {
    id: "settings.advanced", kind: "feature", category: "设置", name: "高级与开发者",
    description: "远程情绪、外部 Agent、本地通知、天气位置、诊断与开发工具。",
    tier: "core", defaultEnabled: true, toggleable: false, stability: "stable", manage: "advanced",
  },
];

const BY_ID = new Map(FEATURES.map((f) => [f.id, f]));

function featureMeta(id) {
  return BY_ID.get(String(id || "")) || null;
}

/**
 * 当前生效状态：core 恒为 true；用户覆盖优先；否则看 defaultEnabled。
 * store 是 catalog/store.js 的实例（get/set），可注入内存假实现。
 */
function featureEnabled(store, id) {
  const f = featureMeta(id);
  if (!f) return true;
  if (f.tier === "core" || (f.defaultEnabled === true && !f.toggleable)) return true;
  let override;
  try { override = store && typeof store.get === "function" ? store.get(id) : undefined; } catch { override = undefined; }
  if (typeof override === "boolean") return override;
  return f.defaultEnabled !== false;
}

function listFeatures(store) {
  return FEATURES.map((f) => ({ ...f, enabled: featureEnabled(store, f.id) }));
}

module.exports = { FEATURES, featureMeta, featureEnabled, listFeatures };
