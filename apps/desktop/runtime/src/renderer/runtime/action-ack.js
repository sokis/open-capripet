// runtime/action-ack.js — B0.3 动作即时 ack：actFromCommand / playAction 的即时结果 → pet:action-result。
// 只给带 requestId 的 pet:cmd action 用；assistant:action-result 仍是终态账本（action-report.js），不能混用。

/** renderer 的 reason → 宿主可判读的稳定 code（契约 §3.4：unknown / cooldown / canInterrupt / arbiter）。 */
/** @type {Record<string, string>} */
const CODE_BY_REASON = {
  "unknown-action": "unknown",
  "unknown": "unknown",
  "no-match": "unknown",
  "cooldown": "cooldown",
  "busy": "canInterrupt",
  "tick-arbitration": "arbiter",
  "hourly-cap": "arbiter",
  "no-state": "no-state",
  "reduced-motion": "reduced-motion",
};

/**
 * actFromCommand 的即时结果 → ack code；已接受返回 null。
 * @param {any} result
 * @returns {string | null}
 */
export function actionAckCode(result) {
  if (result && result.ok === true) return null;
  const reason = result && typeof result.reason === "string" ? result.reason : "";
  if (!reason) return "rejected";
  return CODE_BY_REASON[reason] || reason.slice(0, 40);
}

/**
 * 把这次 actFromCommand 的即时结果回给宿主（不等终态）。
 * @param {string} requestId
 * @param {any} result
 * @param {{ reportActionAck?: (payload: any) => void } | null} [api] 可注入便于单测
 * @returns {boolean}
 */
export function reportActionAck(requestId, result, api) {
  try {
    const petApi = api || (typeof window !== "undefined" ? window.petAPI : null);
    if (!requestId || !petApi || typeof petApi.reportActionAck !== "function") return false;
    const ok = !!(result && result.ok === true);
    petApi.reportActionAck({
      requestId: String(requestId).slice(0, 80),
      ok,
      code: ok ? null : actionAckCode(result),
    });
    return true;
  } catch { return false; }
}

export { CODE_BY_REASON };
