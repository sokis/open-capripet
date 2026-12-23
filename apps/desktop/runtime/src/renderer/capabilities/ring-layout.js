// capabilities/ring-layout.js — 星环纯几何：槽位、弧/紧凑布局、命中、标签位置。

export const HEAD_OFFSET_RATIO = 0.43;
export const SWEEP_DEG = 300;
export const START_DEG = 210;
export const AUTO_CLOSE_PAD = 80;
export const AUTO_CLOSE_AWAY_MS = 700;
// 鼠标已经甩得很远时不必再等：越远收得越快，避免「环开着没人管」的卡住感。
export const AUTO_CLOSE_FAR_PAD = 170;
export const AUTO_CLOSE_FAR_MS = 320;
export const AUTO_CLOSE_IDLE_MS = 6000;
export const TOGGLE_COOLDOWN_MS = 400;
export const HOVER_MS = 80;
// 进入卫星 120ms 内必须看到名字：80ms 防抖 + 40ms 标签延迟。
export const LABEL_DELAY_MS = 40;
export const DRIFT_DEG = 6;
export const HOST_ACTIONS = [
  { id: "host:chat", label: "聊天" },
  { id: "host:notes", label: "待办" },
  { id: "host:rest", label: "休息" },
  { id: "host:more", label: "更多" },
];

/** 槽位显示名：包动作 label、宿主动作与资料片分组统一在这里取。 */
export function ringLabels(config) {
  const map = {};
  for (const a of (config && config.actions) || []) {
    if (a && a.id) map[a.id] = a.label || a.id;
  }
  for (const h of HOST_ACTIONS) map[h.id] = h.label;
  const groups = (config && config.ring && config.ring.groups) || [];
  for (const g of groups) map[`group:${g.id}`] = g.label;
  return map;
}

// compact 只放一圈：4 个核心动作 + 聊天 / 待办 / 更多。
// 「休息」退到「更多」的原生菜单（那里本来就有「睡觉 / 唤醒」），
// 但面板入口不能丢——贴边时最常点的两扇门就是聊天和待办。
export const COMPACT_HOST_IDS = ["host:chat", "host:notes", "host:more"];

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

export function scaleK(size) {
  const S = Number(size) || 128;
  const base = clamp(S / 128, 0.85, 2.8);
  // 解锁无限尺寸后宠物可能超过 600：过 600 不再压平，按 600 的比例继续长大，
  // 否则 1200 的宠物周围只有 600 时的星环（小得点不到）。
  return S <= 600 ? base : Math.max(base, 2.8 * S / 600);
}

export function bloomEdge(size) {
  const S = Number(size) || 128;
  return Math.max(S, 2 * Math.ceil(124 * scaleK(S)));
}

export function defaultHead(size) {
  const S = Number(size) || 128;
  return { x: S / 2, y: HEAD_OFFSET_RATIO * S };
}

/** 0° 向上、顺时针为正。 */
export function polar(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
}

export function slotAngles(n, startDeg = START_DEG, sweepDeg = SWEEP_DEG) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  if (count <= 0) return [];
  if (count === 1) return [startDeg];
  const step = sweepDeg / (count - 1);
  return Array.from({ length: count }, (_, i) => {
    const raw = startDeg + i * step;
    return ((raw % 360) + 360) % 360;
  });
}

export function hashPhase(id) {
  const s = String(id || "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 0xffffffff;
}

export function driftPeriod(id) {
  return 6000 + hashPhase(id) * 3000;
}

export function driftedAngle(baseDeg, id, now, opts = {}) {
  if (opts.reduced || opts.frozen) return baseDeg;
  const period = driftPeriod(id);
  const phase = hashPhase(id) * Math.PI * 2;
  const t = (Number(now) || 0) / period * Math.PI * 2 + phase;
  const amp = opts.slow ? DRIFT_DEG * 0.3 : DRIFT_DEG;
  return baseDeg + Math.sin(t) * amp;
}

// ---------- 开环编排（仪式感的时间轴，纯函数，可单测） ----------
// 编排：星核点亮 → 轨道自缺口描边 → 内环顺时针错峰展开 → 外环随后展开。
// 时间都写在这里，CSS 只负责插值和关键帧；渲染器读取后写 inline animation-delay/duration。
export const OPEN_CORE_DELAY = 40;
export const OPEN_CORE_MS = 420;
// 星核不放在环心（那是宠物的鼻尖，白星压在白毛上等于没画），
// 而是抬到头顶上方：透明背景上看得见，也不挡脸。
export const CORE_LIFT_RATIO = 0.30;
export const OPEN_BAND_DELAY = 20;
export const OPEN_BAND_MS = 340;
export const OPEN_INNER_DELAY = 80;
export const OPEN_INNER_MS = 280;
export const OPEN_INNER_STAGGER = 16;
export const OPEN_OUTER_DELAY = 150;
export const OPEN_OUTER_MS = 300;
export const OPEN_OUTER_STAGGER = 18;
// 关环收拢（CSS ringFold）时间轴：入场是内环先、外环后；出场反过来（外环先收、内环后收），
// 像潮水退回去。关环总预算压短，但不能让窗口缩回等太久。
export const CLOSE_MS = 220;
export const RETRACT_OUTER_MS = 220;
export const RETRACT_INNER_MS = 200;
export const RETRACT_OUTER_STAGGER = 12;
export const RETRACT_INNER_DELAY = 80;
export const RETRACT_INNER_STAGGER = 10;
// 收环时卫星朝「环外」飘 10px 并缩到 .45 再碎掉：不缩到宠物脸上，但动作要读得出来。
export const RETRACT_DRIFT_PX = 10;

/**
 * 星核的窗口坐标：full 抬到头顶上方，compact 不做星核（小窗里会和顶环槽位打架）。
 * 返回 null 表示这一模式不点火。
 */
export function ringCorePoint(mode, center, size) {
  if (!center) return null;
  if (mode === "compact") return null;
  return { x: center.x, y: center.y - CORE_LIFT_RATIO * (Number(size) || 128) };
}

// 入场的起飞点：不从头/脸的中心飞（会横穿宠物），而是沿半径**向内**退一小段，
// 圆盘从自己的轨道内侧“长”出来，既不穿过身体，也还有方向感。
export const UNFURL_TRAVEL_RATIO = 0.32;
export const UNFURL_TRAVEL_MAX = 22;

/** 返回相对槽位终点的偏移（负径向）：CSS 用它把入场起点拉回轨道内侧。 */
export function unfurlOffset(slot, layout) {
  const center = (layout && layout.center) || { x: 0, y: 0 };
  const dx = slot.x - center.x;
  const dy = slot.y - center.y;
  const len = Math.hypot(dx, dy) || 1;
  const travel = Math.min(UNFURL_TRAVEL_MAX, len * UNFURL_TRAVEL_RATIO);
  return { x: -dx / len * travel, y: -dy / len * travel, travel };
}

/** 从 210°（缺口右下端）起顺时针的展开次序：先亮起来的永远是最靠近缺口的槽位。 */
function sweepOrder(slots) {
  return slots
    .map((slot, index) => ({ slot, index, p: ((Number(slot.angle) - START_DEG) % 360 + 360) % 360 }))
    .sort((a, b) => a.p - b.p || a.index - b.index)
    .map((x) => x.slot);
}

/**
 * 每个槽位的入场延迟与时长。减动时全部归零，交给 `#ring.is-reduced` 的纯淡入。
 * 返回 `total` 供门禁/调试断言「入场不是瞬切，但也不会拖超过 700ms」。
 */
export function unfurlTiming(layout, opts = {}) {
  const slots = layout && Array.isArray(layout.slots) ? layout.slots : [];
  if (opts.reduced) {
    return { reduced: true, total: 0, items: slots.map((s) => ({ id: s.id, delay: 0, dur: 0 })) };
  }
  const items = [];
  sweepOrder(slots.filter((s) => s.ring === "inner"))
    .forEach((s, i) => items.push({ id: s.id, delay: OPEN_INNER_DELAY + i * OPEN_INNER_STAGGER, dur: OPEN_INNER_MS }));
  sweepOrder(slots.filter((s) => s.ring === "outer"))
    .forEach((s, i) => items.push({ id: s.id, delay: OPEN_OUTER_DELAY + i * OPEN_OUTER_STAGGER, dur: OPEN_OUTER_MS }));
  const total = items.reduce((max, it) => Math.max(max, it.delay + it.dur), 0);
  return { reduced: false, total, items };
}

/** 收环时每个槽位的「向外飘」向量（单位：相对槽位终点的偏移）。 */
export function retractDrift(slot, layout, px = RETRACT_DRIFT_PX) {
  const center = (layout && layout.center) || { x: 0, y: 0 };
  const dx = slot.x - center.x;
  const dy = slot.y - center.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len * px, y: dy / len * px };
}

/**
 * 收环时间轴：入场的反向潮汐——外环先收、内环后收，二者都按顺时针次序的逆序回收。
 * 返回 `total` 给调用方等待；减动时返回 90ms 纯淡出。
 */
export function retractTiming(layout, opts = {}) {
  const slots = layout && Array.isArray(layout.slots) ? layout.slots : [];
  if (opts.reduced) {
    return { reduced: true, total: 90, items: slots.map((s) => ({ id: s.id, delay: 0, dur: 90 })) };
  }
  const items = [];
  sweepOrder(slots.filter((s) => s.ring === "outer")).reverse()
    .forEach((s, i) => items.push({ id: s.id, delay: i * RETRACT_OUTER_STAGGER, dur: RETRACT_OUTER_MS }));
  sweepOrder(slots.filter((s) => s.ring === "inner")).reverse()
    .forEach((s, i) => items.push({ id: s.id, delay: RETRACT_INNER_DELAY + i * RETRACT_INNER_STAGGER, dur: RETRACT_INNER_MS }));
  const total = items.reduce((max, it) => Math.max(max, it.delay + it.dur), 0);
  return { reduced: false, total, items };
}

/**
 * 生成可见槽位：full（6 核心 + 外环）或 compact（4 核心 + 聊天/待办/更多，全在基础窗内）。
 * compact：面板入口与「更多」不因贴边而消失；分组展开为「下钻」——分组动作占用内环，不外叠子环。
 */
export function layoutRing(input = {}) {
  const S = Number(input.size) || 128;
  const k = scaleK(S);
  // 模式只剩 full / compact：放不下整环时整环退 compact（不再有裁外环的 arc 半环）。
  const mode = input.mode === "compact" ? "compact" : "full";
  const center = input.center || defaultHead(S);
  const r1 = mode === "compact" ? 0.34 * S : 62 * k;
  const r2 = 92 * k;
  const r3 = 102 * k;
  const coreAll = Array.isArray(input.core) ? input.core.filter(Boolean) : [];
  const groups = Array.isArray(input.groups) ? input.groups : [];
  const shownGroups = groups.slice(0, 3);
  const overflowGroups = groups.slice(3);
  const host = HOST_ACTIONS.map((h) => ({ ...h }));

  const compactCore = coreAll.slice(0, 4);
  const compact = mode === "compact";
  const compactHosts = compact
    ? HOST_ACTIONS.filter((h) => COMPACT_HOST_IDS.includes(h.id))
    : [];
  const openGroup = input.openGroup
    ? groups.find((g) => g.id === input.openGroup)
    : null;
  // 下钻：分组动作直接占用内环，不再在 r2 外面再叠一圈子环——
  // 旧 r3=102k 只比外环 r2=92k 大 10k，圆盘直径 28k，子环和外环会压在一起。
  const drill = !compact && openGroup && Array.isArray(openGroup.actions) && openGroup.actions.length
    ? openGroup.actions.slice(0, 6)
    : null;
  const coreIds = compact ? compactCore : (drill || coreAll);
  // compact 是 4 核心 + 3 个宿主（聊天/待办/更多）共 7 个点；核心不能只按 4 个点算，
  // 否则核心会和宿主落在同一角度、互相盖住。
  const compactAngles = compact ? slotAngles(compactCore.length + compactHosts.length) : null;
  const coreAngles = compactAngles ? compactAngles.slice(0, compactCore.length) : slotAngles(coreIds.length);

  const slots = [];
  const disc = compact
    ? { diameter: 18 * k, hit: 28 * k }
    : { diameter: 28 * k, hit: 40 * k };

  coreIds.forEach((id, i) => {
    const angle = coreAngles[i];
    if (angle == null) return;
    slots.push({
      id,
      kind: drill ? "ext" : "core",
      ring: "inner",
      angle,
      r: r1,
      groupId: drill ? openGroup.id : undefined,
      diameter: disc.diameter,
      hit: disc.hit,
      label: input.labels && input.labels[id] || id,
    });
  });

  if (compact) {
    compactHosts.forEach((h, i) => {
      slots.push({
        id: h.id, kind: "host", ring: "inner",
        angle: compactAngles[compactCore.length + i], r: r1,
        diameter: disc.diameter, hit: disc.hit, label: h.label,
      });
    });
  } else {
    const outerItems = [
      ...host,
      ...shownGroups.map((g) => ({
        id: `group:${g.id}`, label: g.label, kind: "group", groupId: g.id,
        // 分组用该资料片第一个动作的记号，避免三个分组都是一样的三点簇。
        markId: Array.isArray(g.actions) && g.actions.length ? g.actions[0] : null,
      })),
    ];
    const outerAngles = slotAngles(outerItems.length);
    outerItems.forEach((item, i) => {
      const isGroup = item.kind === "group";
      const active = !!(drill && isGroup && item.groupId === openGroup.id);
      slots.push({
        id: item.id,
        kind: item.kind || "host",
        ring: "outer",
        groupId: item.groupId,
        markId: item.markId,
        angle: outerAngles[i],
        r: r2,
        diameter: 28 * k,
        hit: 40 * k,
        label: item.label,
        active,
        dimmed: !!(drill && isGroup && !active),
      });
    });
  }

  const placed = slots.map((slot, index) => {
    const angle = driftedAngle(slot.angle, slot.id, input.now || 0, {
      reduced: !!input.reduced,
      frozen: input.hoverId === slot.id,
      slow: !!(input.hoverId && input.hoverId !== slot.id),
    });
    const p = polar(center.x, center.y, slot.r, angle);
    return { ...slot, angleNow: angle, x: p.x, y: p.y, z: index };
  });

  return {
    mode, k, S, center, r1, r2, r3,
    disc,
    drilledGroup: drill ? openGroup.id : null,
    coreHidden: compact ? coreAll.slice(4) : (drill ? coreAll.slice() : []),
    overflowGroups,
    slots: placed,
  };
}

export function hitTest(layout, x, y) {
  if (!layout || !Array.isArray(layout.slots)) return null;
  let best = null;
  let bestD = Infinity;
  for (const slot of layout.slots) {
    const d = Math.hypot(x - slot.x, y - slot.y);
    const r = (slot.hit || 40) / 2;
    if (d <= r && d < bestD) { best = slot; bestD = d; }
  }
  return best;
}

export function labelPosition(slot, center) {
  if (!slot || !center) return { x: 0, y: 0 };
  const dx = slot.x - center.x;
  const dy = slot.y - center.y;
  const len = Math.hypot(dx, dy) || 1;
  const k = (slot.diameter || 28) / 28;
  const pad = (slot.diameter || 28) / 2 + 10 * k;
  return { x: slot.x + dx / len * pad, y: slot.y + dy / len * pad };
}

export function outsideDistance(layout, x, y) {
  if (!layout || !layout.center) return Infinity;
  const r = (layout.mode === "compact" ? layout.r1 : layout.r2) + 24 * (layout.k || 1);
  return Math.max(0, Math.hypot(x - layout.center.x, y - layout.center.y) - r);
}


/** 旧包没有 ring 字段时，用 click 动作生成内环。 */
export function resolveRingCatalog(config) {
  const ring = config && config.ring;
  if (ring && Array.isArray(ring.core) && ring.core.length) {
    return { core: ring.core.slice(), groups: Array.isArray(ring.groups) ? ring.groups : [] };
  }
  const actions = Array.isArray(config && config.actions) ? config.actions : [];
  const click = actions
    .filter((a) => Array.isArray(a.tags) && a.tags.includes("click") && a.id)
    .map((a) => a.id)
    .slice(0, 6);
  return { core: click, groups: [] };
}

export function canOpenRing(flags = {}) {
  if (flags.chatBeat) return false;
  if (flags.frozen) return false;
  if (flags.dragging) return false;
  if (flags.bouncing) return false;
  if (flags.pressing) return false;
  return true;
}

export const ORBIT_GAP_START = 150;
export const ORBIT_GAP_END = 210;
export const ORBIT_STAR_COUNT = 32;
export const ORBIT_DUST_COUNT = 16;

/** 底部 60° 缺口（不含 150/210 两端，两端仍属轨道）。 */
export function inOrbitGap(deg) {
  const d = ((Number(deg) % 360) + 360) % 360;
  return d > ORBIT_GAP_START && d < ORBIT_GAP_END;
}

/** t∈[0,1] 沿 210° 顺时针扫过 300°，落到 150°。 */
export function orbitBandDegree(t) {
  const u = clamp(Number(t) || 0, 0, 1);
  const raw = START_DEG + u * SWEEP_DEG;
  return ((raw % 360) + 360) % 360;
}

function unitHash(n) {
  let h = 2166136261 ^ (Number(n) || 0);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * 沿 300° 轨道的稀疏星点与微尘。位置由哈希决定，可复现，不进内核 tick。
 * 径向微抖仍落在细带上，底部缺口不放点。
 */
export function orbitStarBand(cx, cy, r, opts = {}) {
  const starN = opts.starCount ?? ORBIT_STAR_COUNT;
  const dustN = opts.dustCount ?? ORBIT_DUST_COUNT;
  const items = [];
  for (let i = 0; i < starN; i++) {
    const jitterT = (unitHash(i) - 0.5) * 0.7 / Math.max(1, starN);
    const deg = orbitBandDegree((i + 0.5) / starN + jitterT);
    const ja = (unitHash(i + 91) - 0.5) * 5;
    const ang = deg + ja;
    if (inOrbitGap(ang)) continue;
    const jr = (unitHash(i + 17) - 0.5) * 14;
    const p = polar(cx, cy, r + jr, ang);
    const h = unitHash(i + 3);
    items.push({
      kind: h > 0.72 ? "spark" : "star",
      x: p.x, y: p.y,
      s: 0.45 + h * 1.15,
      o: 0.10 + h * 0.16,
    });
  }
  for (let i = 0; i < dustN; i++) {
    const deg = orbitBandDegree((i + 0.5) / dustN);
    if (inOrbitGap(deg)) continue;
    const jr = (unitHash(i + 200) - 0.5) * 18;
    const p = polar(cx, cy, r + jr, deg);
    const h = unitHash(i + 11);
    items.push({
      kind: "dust",
      x: p.x, y: p.y,
      s: 1.6 + h * 3.2,
      o: 0.04 + h * 0.06,
    });
  }
  return items;
}

/** 从 210° 顺时针到 150° 的 300° SVG 弧，不是闭合圆。 */
export function orbitArcPath(cx, cy, r) {
  const start = polar(cx, cy, r, START_DEG);
  const end = polar(cx, cy, r, ORBIT_GAP_START);
  return `M${start.x} ${start.y} A${r} ${r} 0 1 1 ${end.x} ${end.y}`;
}

/** 星尘带 SVG：软渐变弧 + 稀疏圆点/菱星，无刻度线、无准星、无封口圆。 */
export function orbitBandMarkup(cx, cy, r) {
  const path = orbitArcPath(cx, cy, r);
  const wash = Math.max(10, r * 0.28);
  const core = Math.max(6, r * 0.14);
  // 300° 弧长写进 --ring-arc：CSS 用 stroke-dashoffset 从缺口端把轨道「描」出来。
  const arcLen = (r * SWEEP_DEG * Math.PI / 180).toFixed(1);
  const parts = [
    `<g class="ring-dust-drift" style="transform-origin:${cx}px ${cy}px;--ring-arc:${arcLen}">`,
    `<path class="ring-dust-wash" d="${path}" fill="none" stroke="#7FD4FF" stroke-width="${wash.toFixed(1)}" stroke-opacity="0.045" stroke-linecap="round"/>`,
    `<path class="ring-dust-wash ring-dust-wash-silver" d="${path}" fill="none" stroke="#C9D6E8" stroke-width="${core.toFixed(1)}" stroke-opacity="0.07" stroke-linecap="round"/>`,
    `<g class="ring-dust-stars">`,
  ];
  for (const s of orbitStarBand(cx, cy, r)) {
    const x = s.x.toFixed(2);
    const y = s.y.toFixed(2);
    const fill = s.kind === "dust" ? "#7FD4FF" : "#C9D6E8";
    if (s.kind === "spark") {
      parts.push(`<polygon points="${x},${(s.y - s.s).toFixed(2)} ${(s.x + s.s).toFixed(2)},${y} ${x},${(s.y + s.s).toFixed(2)} ${(s.x - s.s).toFixed(2)},${y}" fill="${fill}" fill-opacity="${s.o.toFixed(3)}"/>`);
    } else {
      parts.push(`<circle cx="${x}" cy="${y}" r="${s.s.toFixed(2)}" fill="${fill}" fill-opacity="${s.o.toFixed(3)}"/>`);
    }
  }
  parts.push("</g></g>");
  return parts.join("");
}

/** 开花窗左上角：基础窗位置减去开花偏移，使头心钉住。 */
export function ringPinOrigin(pos = {}, offset = {}) {
  return {
    x: Math.round((Number(pos.x) || 0) - (Number(offset.x) || 0)),
    y: Math.round((Number(pos.y) || 0) - (Number(offset.y) || 0)),
  };
}

/**
 * 环已打开时的指针策略。
 * dragstart 保持钉住；toss（松手进入抛出/弹跳）才关环；longpress 忽略蓄力。
 */
export function ringOpenPointerAction(phase) {
  if (phase === "dragstart") return "keep";
  if (phase === "toss") return "close";
  if (phase === "longpress") return "ignore";
  if (phase === "bodyclick") return "close";
  return "none";
}
