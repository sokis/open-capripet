// ai/errors.js — 模型错误归一：provider 的原始错误 → 宿主错误码（不包含密钥或请求头）。
"use strict";

/**
 * @param {string} message
 * @param {{status?: number, stopReason?: string}} [meta]
 */
function mapError(message, meta = {}) {
  const text = String(message || "");
  const status = Number(meta && meta.status) || 0;
  const stop = meta && meta.stopReason ? String(meta.stopReason) : "";
  if (stop === "aborted") return "E_AI_TIMEOUT";
  if (status === 401 || status === 403) return "E_AI_AUTH";
  if (status === 429) return "E_AI_QUOTA";
  if (status === 404) return "E_AI_NO_MODEL";
  if (status >= 500) return "E_AI_DOWN";
  if (/(timeout|timed out|aborted|abort)/i.test(text)) return "E_AI_TIMEOUT";
  if (/(401|403|unauthori[sz]ed|invalid api[ _-]?key|incorrect api[ _-]?key|authentication|permission denied)/i.test(text)) {
    return "E_AI_AUTH";
  }
  if (/(429|rate[ _-]?limit|too many requests|quota|insufficient|billing|credit balance)/i.test(text)) {
    return "E_AI_QUOTA";
  }
  if (/(model[^.]{0,20}not found|not found[^.]{0,20}model|does not exist|no such model|unknown model|invalid model)/i.test(text)) {
    return "E_AI_NO_MODEL";
  }
  if (/(econnrefused|fetch failed|network|enotfound|connection|service unavailable|502|503)/i.test(text)) {
    return "E_AI_DOWN";
  }
  if (/(unsupported|not support(ed)?|does not support)/i.test(text)) return "E_AI_UNSUPPORTED";
  // 注意：不能把 connection refused 当内容拒绝（refused 不是内容策略）。
  if (/(content[ _-]?(policy|filter)|safety|moderation|flagged|output[ _-]?blocked|request[ _-]?blocked)/i.test(text)) {
    return "E_AI_BLOCKED";
  }
  return "E_AI_DOWN";
}

module.exports = { mapError };
