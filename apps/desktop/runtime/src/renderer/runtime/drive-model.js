// runtime/drive-model.js — 驱力纯函数核（零依赖：不读 store、不读时钟）。

// 把数值夹到 [0, 1]。
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// 静默窗口内同一交互的重复次数；窗口外视为重新计数。
export function windowRepeatCount(entry, now, windowMs) {
  if (!entry || typeof entry.lastAt !== "number") return 0;
  return now - entry.lastAt <= windowMs ? entry.count || 0 : 0;
}

// 一次交互：耐心按「基础 + 重复」扣减，无聊按比例回落，并记录重复键。
export function applyInteraction(params, drives, key, now) {
  const p = params.patience;
  const rep = windowRepeatCount(drives.repeat && drives.repeat[key], now, p.repeatWindowMs);
  const cost = p.baseCost + rep * p.repeatCost;
  const repeat = { ...(drives.repeat || {}) };
  repeat[key] = { count: rep + 1, lastAt: now };
  return {
    ...drives,
    patience: clamp01(drives.patience - cost),
    boredom: drives.boredom * (1 - params.boredom.dropOnInteract),
    lastInteractAt: now,
    lastCost: cost,
    repeat,
  };
}

// 时间推进：安静后回充耐心，冷静期后累积无聊（对话中不涨），并淘汰过期重复键。
export function stepDrives(params, drives, now, dt, opts = {}) {
  const p = params.patience;
  const b = params.boredom;
  const secs = dt / 1000;
  const quiet = now - drives.lastInteractAt > p.quietMs;
  const patience = quiet ? Math.min(1, drives.patience + p.refillPerSec * secs) : drives.patience;
  const canBore = !opts.chatBeat && now - drives.lastInteractAt > b.riseAfterMs;
  const boredom = canBore && b.risePerSec > 0
    ? Math.min(1, drives.boredom + b.risePerSec * secs)
    : drives.boredom;
  const repeat = {};
  for (const [key, entry] of Object.entries(drives.repeat || {})) {
    if (now - entry.lastAt <= p.repeatWindowMs) repeat[key] = entry;
  }
  return { ...drives, patience, boredom, repeat };
}

// 耐心越低越敏感：命中阈值下降、烦躁时长拉长。
export function effectiveOverstim(params, patience) {
  const o = params.overstim;
  const t = 1 - clamp01(patience);
  return {
    hitThreshold: Math.max(1, Math.round(o.hits + (o.minHits - o.hits) * t)),
    annoyedDuration: o.annoyedMs + (o.maxAnnoyedMs - o.annoyedMs) * t,
  };
}

// 记录一次命中；烦躁期内一律拒绝，短窗内达标进入烦躁。
export function noteHit(params, drives, now) {
  if (now < drives.annoyedUntil) {
    return { drives: { ...drives, refused: drives.refused + 1 }, refused: true };
  }
  const o = params.overstim;
  const { hitThreshold, annoyedDuration } = effectiveOverstim(params, drives.patience);
  const hits = (drives.hits || []).filter((t) => now - t < o.windowMs);
  hits.push(now);
  if (hits.length >= hitThreshold) {
    return {
      drives: { ...drives, hits: [], annoyedUntil: now + annoyedDuration, refused: drives.refused + 1 },
      refused: true,
    };
  }
  return { drives: { ...drives, hits }, refused: false };
}

// 耐心低于 withdrew 阈值即处于 withdrawn 状态（会拒绝靠近）。
export function isWithdrawn(patienceParams, patience) {
  return patience < patienceParams.withdrawAt;
}

// 无聊驱动的两个出口：闲聊与靠近；postChat 冷静期内都不触发。
export function boredomWants(params, drives, now) {
  const b = params.boredom;
  const postOk = now >= drives.postChatUntil;
  return {
    chatter: postOk && drives.boredom >= b.chatterAt && now - drives.lastChatterAt >= b.chatterGapMs,
    approach: postOk && !isWithdrawn(params.patience, drives.patience)
      && drives.boredom >= b.approachAt && now - drives.lastApproachAt >= b.approachCooldownMs,
  };
}

// 自主开口准入：对话节拍、静音、postChat、间隔与 solitude 的无聊阈值都要满足。
export function admitAutonomousSpeak(params, drives, now, opts = {}) {
  if (opts.chatBeat || opts.quiet || now < drives.postChatUntil) return false;
  if (drives.lastChatterAt !== 0 && now - drives.lastChatterAt < params.boredom.chatterGapMs) return false;
  if (opts.kind === "solitude" && drives.boredom < params.boredom.chatterAt) return false;
  return true;
}

// 记下这次的开口时刻，供 chatterGapMs 使用。
export function stampChatter(drives, now) {
  return { ...drives, lastChatterAt: now };
}


// 中断靠近腿：只清进行中标记，不写到达时刻，避免误入 rush 宽限。
export function interruptApproach(drives) {
  return { ...drives, approachActive: false };
}

// 靠近腿真正到达：清进行中标记，并记下到达时刻供宽限使用。
export function arriveApproach(drives, now) {
  return { ...drives, approachActive: false, approachLegEndedAt: now };
}

// 有光标且够远、有工作区、漫游开着才走路；无光标只张望，绝不把 dist 当成无穷远去走。
export function chooseApproachGait({ hasCursor, dist, walkPx, roamEnabled, hasWork }) {
  if (!hasCursor || !hasWork || !roamEnabled || !(dist > walkPx)) return "look";
  return "walk";
}

// 靠近腿进行中，或刚结束仍处于宽限期时，抑制 rush 速度。
export function shouldSuppressRush(params, drives, now) {
  if (drives.approachActive === true) return true;
  return drives.approachLegEndedAt > 0
    && now - drives.approachLegEndedAt < params.boredom.approachRushGraceMs;
}

// 无聊越高，微行为间隔越短（倍率插值到 microScale）。
export function microIntervalFactor(boredom, params) {
  return 1 - clamp01(boredom) * params.boredom.microScale;
}

// 无聊越高，链式行为间隔越短（倍率插值到 chainScale）。
export function chainIntervalFactor(boredom, params) {
  return 1 - clamp01(boredom) * params.boredom.chainScale;
}
