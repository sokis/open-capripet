// bot/context-manifest.js — B4「这一轮带了什么」：只记录 section 名 / 字符数、记忆 id、文件路径。
// 不记录任何 prompt / 回复 / 记忆正文；清单随 run journal 持久化，供「运行与授权」展示。
'use strict';

function clean(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function idList(list, max = 12) {
  return Array.isArray(list)
    ? list.filter((x) => typeof x === 'string' && x && x.length <= 48).slice(0, max) : [];
}

/**
 * sections: 本轮真正注入 provider 的动态 sections；summaryText: 压缩摘要（history section）。
 * @param {{sections?: Record<string, string>, summaryText?: string, memory?: any, files?: any[]}} [input]
 */
function buildContextManifest(input = {}) {
  const { sections, summaryText, memory, files } = input || {};
  const list = [];
  if (typeof summaryText === 'string' && summaryText.trim()) {
    list.push({ key: 'history', chars: summaryText.length });
  }
  if (sections && typeof sections === 'object') {
    for (const [key, text] of Object.entries(sections)) {
      if (typeof text === 'string' && text) list.push({ key, chars: text.length });
    }
  }
  const out = {};
  if (list.length) out.sections = list.slice(0, 16);
  if (memory && typeof memory === 'object') {
    const m = {
      ...(idList(memory.facts).length ? { facts: idList(memory.facts) } : {}),
      ...(idList(memory.agreements).length ? { agreements: idList(memory.agreements) } : {}),
      ...(idList(memory.topics, 8).length ? { topics: idList(memory.topics, 8) } : {}),
      ...(idList(memory.threads).length ? { threads: idList(memory.threads) } : {}),
      ...(memory.digest === true ? { digest: true } : {}),
    };
    if (Object.keys(m).length) out.memory = m;
  }
  if (Array.isArray(files) && files.length) out.files = files.slice(0, 20);
  return Object.keys(out).length ? out : null;
}

/** 把一个工具成功读取/写入/选图记进清单（只留安全字段，不含绝对路径与图片内容）。 */
function noteAccessedFile(files, entry) {
  if (!Array.isArray(files) || !entry || typeof entry !== 'object') return;
  const kind = clean(entry.kind, 24);
  if (!kind) return;
  const path = entry.path ? clean(entry.path, 160) : '';
  const name = entry.name ? clean(entry.name, 120) : '';
  if (!path && !name) return;
  const key = `${kind}|${name}|${path}`;
  if (files.some((f) => `${f.kind}|${f.name || ''}|${f.path || ''}` === key)) return;
  if (files.length >= 20) return;
  files.push({ kind, ...(name ? { name } : {}), ...(path ? { path } : {}) });
}

module.exports = { buildContextManifest, noteAccessedFile };
