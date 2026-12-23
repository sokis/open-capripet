// host/ring-catalog.js — 星环目录合成。宿主端口，不是包/内核。
// core 只从基础包取；资料片只进分组，永不进内环。
"use strict";

const RING_CORE_LIMIT = 6;
const RING_GROUP_ACTION_LIMIT = 6;
const RING_GROUP_LIMIT = 3;

function taggedIds(actions, tag, seen) {
  const out = [];
  for (const action of actions) {
    if (!action || typeof action.id !== "string" || !action.id) continue;
    if (seen.has(action.id)) continue;
    if (!Array.isArray(action.tags) || !action.tags.includes(tag)) continue;
    seen.add(action.id);
    out.push(action.id);
  }
  return out;
}

/** 资料片短名：取「·」前一段，最多 10 字；缺省用 id。 */
function shortExtensionLabel(name, id) {
  const raw = typeof name === "string" ? name.trim() : "";
  const first = (raw.split(/[·•]/)[0] || raw).trim() || id;
  return Array.from(first).slice(0, 10).join("") || id;
}

/**
 * 合成星环目录。未知 / 重复 id 直接过滤，返回空数组也不报错（渲染器回退）。
 * `extensions` 视为「已启用」列表，调用方只传入当前启用的资料片。
 */
function buildRingCatalog(input = {}) {
  const base = Array.isArray(input.baseActions) ? input.baseActions : [];
  const used = new Set();
  const core = [];
  for (const id of taggedIds(base, "ring", used)) {
    core.push(id);
    if (core.length >= RING_CORE_LIMIT) break;
  }
  if (core.length < RING_CORE_LIMIT) {
    const padSeen = new Set(used);
    for (const id of taggedIds(base, "click", padSeen)) {
      if (used.has(id)) continue;
      used.add(id);
      core.push(id);
      if (core.length >= RING_CORE_LIMIT) break;
    }
  }

  const groups = [];
  const extSeen = new Set();
  for (const ext of Array.isArray(input.extensions) ? input.extensions : []) {
    if (!ext || typeof ext.id !== "string" || !ext.id) continue;
    if (extSeen.has(ext.id)) continue;
    extSeen.add(ext.id);
    const label = shortExtensionLabel(ext.label || ext.name, ext.id);
    const actions = [];
    const actSeen = new Set();
    const list = Array.isArray(ext.actions) ? ext.actions : [];
    for (const action of list) {
      if (!action || typeof action.id !== "string" || !action.id) continue;
      if (actSeen.has(action.id)) continue;
      actSeen.add(action.id);
      actions.push(action.id);
      if (actions.length >= RING_GROUP_ACTION_LIMIT) break;
    }
    groups.push({ id: ext.id, label, actions });
    if (groups.length >= RING_GROUP_LIMIT) break;
  }
  return { core, groups };
}

module.exports = {
  RING_CORE_LIMIT,
  RING_GROUP_ACTION_LIMIT,
  RING_GROUP_LIMIT,
  shortExtensionLabel,
  buildRingCatalog,
};
