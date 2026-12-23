// bot/usage.js — F4 用量回执：把 pi-ai 的 usage 归一成可持久化的小对象。
// 只保留 token 计数与费用（USD），不含任何 prompt / 回复 / 图片内容。
'use strict';

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/**
 * 接受 pi-ai 原生 usage（input/output/cacheRead/cacheWrite/cost.total/totalFromProvider）
 * 或已经归一化的对象；完全没有 token 计数时返回 null（不预埋 0 假数据）。
 */
function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const inputTokens = num(raw.inputTokens != null ? raw.inputTokens : raw.input);
  const outputTokens = num(raw.outputTokens != null ? raw.outputTokens : raw.output);
  const cacheReadTokens = num(raw.cacheReadTokens != null ? raw.cacheReadTokens : raw.cacheRead);
  const cacheWriteTokens = num(raw.cacheWriteTokens != null ? raw.cacheWriteTokens : raw.cacheWrite);
  const hasAny = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'input', 'output']
    .some((k) => raw[k] != null && Number.isFinite(Number(raw[k])));
  if (!hasAny) return null;
  const totalRaw = raw.totalTokens != null ? raw.totalTokens : raw.total;
  const totalTokens = totalRaw != null && Number.isFinite(Number(totalRaw)) && Number(totalRaw) >= 0
    ? Math.floor(Number(totalRaw)) : inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const cost = raw.cost && typeof raw.cost === 'object' ? raw.cost : null;
  let costUsd;
  let costEstimated;
  if (cost && Number.isFinite(Number(cost.total))) {
    costUsd = Math.max(0, Number(cost.total));
    costEstimated = cost.totalFromProvider !== true;
  } else if (Number.isFinite(Number(raw.costUsd))) {
    costUsd = Math.max(0, Number(raw.costUsd));
    costEstimated = raw.costEstimated !== false;
  }
  const out = /** @type {any} */ ({
    inputTokens, outputTokens, totalTokens,
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
  });
  if (costUsd != null) {
    out.costUsd = Math.round(costUsd * 1e6) / 1e6;
    if (costEstimated) out.costEstimated = true;
  }
  return out;
}

/** 合并多次 usage（例如中途取消 / 多轮工具循环里已发生的部分）。 */
function mergeUsage(a, b) {
  const x = normalizeUsage(a);
  const y = normalizeUsage(b);
  if (!x) return y;
  if (!y) return x;
  const out = /** @type {any} */ ({
    inputTokens: x.inputTokens + y.inputTokens,
    outputTokens: x.outputTokens + y.outputTokens,
    totalTokens: x.totalTokens + y.totalTokens,
  });
  const cr = (x.cacheReadTokens || 0) + (y.cacheReadTokens || 0);
  const cw = (x.cacheWriteTokens || 0) + (y.cacheWriteTokens || 0);
  if (cr) out.cacheReadTokens = cr;
  if (cw) out.cacheWriteTokens = cw;
  if (x.costUsd != null || y.costUsd != null) {
    out.costUsd = Math.round(((x.costUsd || 0) + (y.costUsd || 0)) * 1e6) / 1e6;
    const xEst = x.costUsd != null && x.costEstimated !== false;
    const yEst = y.costUsd != null && y.costEstimated !== false;
    if (xEst || yEst) out.costEstimated = true;
  }
  return out;
}

module.exports = { normalizeUsage, mergeUsage };
