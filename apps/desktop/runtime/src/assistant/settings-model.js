// settings-model.js — settings.json 的纯函数：迁移与 webhook token 生成。
// 从 AssistantService 抽出来，既控制宿主文件体量，也让迁移可独立测试。
'use strict';

const crypto = require('crypto');

const VERSION = 3;

// 返回 null 表示无需迁移；否则给出新文件内容、日志行与「webhook 被安全迁移」标记。
function migrateSettingsFile(cur) {
  const from = Number(cur.version || 1);
  if (from >= VERSION) return null;
  const next = { ...cur, version: VERSION, settings: { ...(cur.settings || {}) } };
  const notes = [];
  if (from < 2) {
    // 老版本默认关 frontmostApp 的理由（要辅助功能授权）已不成立，改成默认开。
    if (next.settings.frontmostApp === false) next.settings.frontmostApp = true;
    notes.push(`[assistant] settings v${from} -> v2 frontmostApp=${next.settings.frontmostApp}`);
  }
  // 历史上「启用但 token 为空」等于任何人都能伪造本机通知；迁移为关闭。
  let webhookDisabled = false;
  if (next.settings.webhook === true && !String(next.settings.webhookToken || '').trim()) {
    next.settings.webhook = false;
    webhookDisabled = true;
    notes.push('[assistant] settings v3：webhook 启用但 token 为空，已迁移为关闭');
  }
  return { next, notes, webhookDisabled };
}

// 开启 webhook 却没有 token 时生成随机 token；调用方负责写入 settings 与持久化。
function ensureWebhookToken(settings) {
  if (String(settings.webhookToken || '').trim()) return null;
  const token = crypto.randomBytes(24).toString('hex');
  settings.webhookToken = token;
  return token;
}

// token 不进日志明文；其余设置原样记录。
function settingLogText(key, value) {
  return key === 'webhookToken' ? '[redacted]' : JSON.stringify(value);
}

module.exports = { VERSION, migrateSettingsFile, ensureWebhookToken, settingLogText };
