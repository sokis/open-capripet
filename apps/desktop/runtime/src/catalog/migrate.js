// catalog/migrate.js — 默认轻量档上线时，把已经使用过的旧能力保留为启用。
// 只补写「没有显式覆盖」且「磁盘上确有使用痕迹」的项；不覆盖用户选择。
"use strict";

function readJson(fs, file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function migrateLegacyUsage({ store, userData, fs, path }) {
  if (!store || !userData || !fs || !path) return { migrated: [] };
  const migrated = [];
  const explicit = (id) => typeof store.get(id) === "boolean";
  const mark = (id, used) => {
    if (!used || explicit(id)) return;
    if (store.set(id, true).ok) migrated.push(id);
  };

  // AI 伙伴：有模型配置或会话历史说明用户已经在用，继续保留；新用户走默认轻量档（关）。
  mark("ai-companion",
    fs.existsSync(path.join(userData, "agent", "ai.json"))
    || fs.existsSync(path.join(userData, "agent", "session.json")));

  // 自定义提醒规则：至少有一条用户规则才保留页面。
  const rules = readJson(fs, path.join(userData, "assistant", "rules.json"));
  mark("assistant.rules", !!(rules && Array.isArray(rules.rules) && rules.rules.length));

  // 记忆：真的存过事实/最近话题才保留；只有默认称呼不算使用。
  const memory = readJson(fs, path.join(userData, "companion", "memory.json"));
  mark("pet.memory",
    !!(memory && (
      (Array.isArray(memory.facts) && memory.facts.length)
      || (Array.isArray(memory.recent) && memory.recent.length)
    )));

  // 剧情：有播放进度才保留。
  const progress = readJson(fs, path.join(userData, "stories", "progress.json"));
  mark("pet.stories", !!(progress && typeof progress === "object"
    && Object.keys(progress.stories || progress).length > 0));

  return { migrated };
}

module.exports = { migrateLegacyUsage };
