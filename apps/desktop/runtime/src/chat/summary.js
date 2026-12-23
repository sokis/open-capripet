// chat/summary.js — 头顶只留首句：面板保留全文，头顶不复读全文。
"use strict";

function firstSentence(text, max = 40) {
  const t = String(text == null ? "" : text).trim().replace(/\s+/g, " ");
  if (!t) return "";
  const hit = t.match(/^(.{1,40}?[。！？!?])/);
  if (hit) return hit[1];
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

module.exports = { firstSentence };
