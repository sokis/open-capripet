// 桌宠漫游与空间感知纯函数（goal / world / memory / gaze / work-area 合并）。
// 全部零 I/O、不读 state；rand 可注入，便于单测/门禁确定性。
// 真源在本包，构建后 输出到桌面运行时 dist/vendor/renderer/。

type Num = number;

// ============ goal.js ============
export const GOAL_KINDS = ["approach", "patrol", "nest", "wander"];

const EDGE_PAD = 12;
const EDGE_INSET = 6;
const NEST_AWAY_MIN = 140;
const NEST_AWAY_MAX = 300;

const num = (v: unknown, d: Num): Num => (Number.isFinite(v) ? (v as Num) : d);

interface Box { minX: Num; maxX: Num; minY: Num; maxY: Num }
interface Point { x: Num; y: Num }

function workBox(work: any, size: any): Box {
  const m = EDGE_PAD;
  return {
    minX: work.x + m,
    maxX: Math.max(work.x + m, work.x + work.width - size.width - m),
    minY: work.y + m,
    maxY: Math.max(work.y + m, work.y + work.height - size.height - m),
  };
}

function clampPoint(p: Point, box: Box): Point {
  return {
    x: Math.min(Math.max(p.x, box.minX), box.maxX),
    y: Math.min(Math.max(p.y, box.minY), box.maxY),
  };
}

const centerOf = (pos: any, size: any): Point => ({ x: pos.x + size.width / 2, y: pos.y + size.height / 2 });

export function approachTarget(ctx: any): Point {
  const box = workBox(ctx.work, ctx.size);
  const me = centerOf(ctx.pos, ctx.size);
  const gap = num(ctx.gapPx, 56);
  const dx = ctx.cursor.x - me.x, dy = ctx.cursor.y - me.y;
  const d = Math.hypot(dx, dy);
  if (!(d > 0)) return clampPoint({ x: ctx.pos.x + gap, y: ctx.pos.y }, box);
  const stop = Math.min(d - gap, num(ctx.walkPx, 420));
  const aim = stop > 0 ? { x: me.x + dx / d * stop, y: me.y + dy / d * stop } : me;
  return clampPoint({ x: aim.x - ctx.size.width / 2, y: aim.y - ctx.size.height / 2 }, box);
}

export function patrolTarget(ctx: any): Point {
  const box = workBox(ctx.work, ctx.size);
  const me = centerOf(ctx.pos, ctx.size);
  const work = ctx.work;
  const rand = ctx.rand || Math.random;
  const goRight = me.x < work.x + work.width / 2 ? true
    : (me.x > work.x + work.width / 2 ? false : rand() < 0.5);
  const x = goRight ? box.maxX - EDGE_INSET : box.minX + EDGE_INSET;
  const y = clampPoint({ x, y: me.y - ctx.size.height / 2 }, box).y;
  return { x, y };
}

export function nestTarget(ctx: any): Point {
  const box = workBox(ctx.work, ctx.size);
  const me = centerOf(ctx.pos, ctx.size);
  const rand = ctx.rand || Math.random;
  let want: Point;
  if (ctx.cursor) {
    const dx = me.x - ctx.cursor.x;
    const dir = dx >= 0 ? 1 : -1;
    const away = NEST_AWAY_MIN + rand() * (NEST_AWAY_MAX - NEST_AWAY_MIN);
    want = { x: me.x + dir * away, y: me.y + (rand() - 0.5) * 80 };
  } else {
    const dir = rand() < 0.5 ? -1 : 1;
    const away = 60 + rand() * 140;
    want = { x: me.x + dir * away, y: me.y + (rand() - 0.5) * 60 };
  }
  return clampPoint({ x: want.x - ctx.size.width / 2, y: want.y - ctx.size.height / 2 }, box);
}

export function wanderTarget(ctx: any): Point {
  const r = ctx.roam || {}, rand = ctx.rand || Math.random;
  const box = workBox(ctx.work, ctx.size);
  const dist = num(r.stepMin, 150) + rand() * (num(r.stepMax, 460) - num(r.stepMin, 150));
  const slope = num(r.slopeMax, 0.55) * (rand() * 2 - 1);
  const sign = rand() < 0.5 ? -1 : 1;
  const dx = sign * dist / Math.sqrt(1 + slope * slope);
  const dy = dx * slope;
  let p = clampPoint({ x: ctx.pos.x + dx, y: ctx.pos.y + dy }, box);
  if (Math.hypot(p.x - ctx.pos.x, p.y - ctx.pos.y) < 60) {
    p = clampPoint({ x: ctx.pos.x + sign * dist, y: ctx.pos.y }, box);
  }
  return p;
}

export function goalWeights(ctx: any): Record<string, Num> {
  const w: { patrol: Num; nest: Num; wander: Num } = { patrol: 0.34, nest: 0.34, wander: 0.32 };
  const boredom = num(ctx.boredom, 0);
  if (ctx.withdrawn) { w.nest += 0.28; w.wander = Math.max(0, w.wander - 0.2); }
  if (boredom >= 0.5) w.nest += 0.16;
  if (ctx.cursorDist > 320) w.patrol += 0.1;
  const recent = Array.isArray(ctx.recent) ? ctx.recent : [];
  const last = recent[recent.length - 1];
  if (last && (w as any)[last] != null) {
    let same = 0;
    for (let i = recent.length - 1; i >= 0 && recent[i] === last; i--) same++;
    (w as any)[last] *= same >= 2 ? 0.15 : 0.45;
  }
  return w;
}

function weightedPick(weights: Record<string, Num>, rand: () => Num): string {
  const entries = Object.entries(weights).filter(([, v]) => v > 0);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (!(total > 0)) return "wander";
  let roll = rand() * total;
  for (const [k, v] of entries) {
    roll -= v;
    if (roll <= 0) return k;
  }
  return entries[entries.length - 1]![0];
}

const REASONS: Record<string, string> = {
  approach: "cursor", patrol: "edge", nest: "corner", wander: "random",
};

export function pickRoamGoal(ctx: any): { kind: string; reason: string; target: Point } {
  const rand = ctx.rand || Math.random;
  const kind = pickKind(ctx, rand);
  const target = kind === "approach" ? approachTarget(ctx)
    : kind === "patrol" ? patrolTarget(ctx)
      : kind === "nest" ? nestTarget(ctx)
        : wanderTarget(ctx);
  const reason = kind === "patrol"
    ? (target.x < centerOf(ctx.pos, ctx.size).x ? "edge-left" : "edge-right")
    : REASONS[kind]!;
  return { kind, reason, target };
}

function pickKind(ctx: any, rand: () => Num): string {
  if (ctx.forceKind === "approach" && ctx.cursor) return "approach";
  if (ctx.forceKind && ctx.forceKind !== "approach" && GOAL_KINDS.includes(ctx.forceKind)) return ctx.forceKind;
  if (ctx.wantApproach && ctx.cursor && ctx.cursorDist >= num(ctx.approachMinPx, 90)) return "approach";
  return weightedPick(goalWeights(ctx), rand);
}

// ============ world.js ============
export const EDGE_COOLDOWN_MS = 18000;
export const FRONT_COOLDOWN_MS = 8000;

export function edgePeekDecision(ctx: any): { side: string; look: string } | null {
  if (!ctx || !ctx.work) return null;
  if (ctx.state !== "idle" || ctx.quiet || ctx.chatBeat) return null;
  if (ctx.seam || ctx.dragging || ctx.pressing) return null;
  const w = ctx.work;
  const nearLeft = ctx.x <= w.x + ctx.edgePx;
  const nearRight = ctx.x >= w.x + w.width - ctx.size.width - ctx.edgePx;
  if (!nearLeft && !nearRight) return null;
  const side = nearLeft ? "left" : "right";
  const look = nearLeft ? "look_right" : "look_left";
  if (ctx.force) return { side, look };
  if (ctx.seen === side) return null;
  if (ctx.lastAt && ctx.now - ctx.lastAt < EDGE_COOLDOWN_MS) return null;
  return { side, look };
}

export function frontNoticeDecision(ctx: any): { look: string } | null {
  if (!ctx) return null;
  const skip = (why: string) => { if (ctx.trace) ctx.trace.skip = why; return null; };
  const next = ctx.next ? String(ctx.next) : null;
  const prev = ctx.prev ? String(ctx.prev) : null;
  if (!next) return skip("no-next-app");
  if (!prev) return skip("first-sample");
  if (next === prev) return skip("same-app");
  if (ctx.quiet) return skip("quiet");
  if (ctx.chatBeat) return skip("chat");
  if (ctx.state !== "idle" && !/^look_/.test(ctx.state)) return skip("state:" + ctx.state);
  if (ctx.seam) return skip("seam");
  if (ctx.dragging) return skip("dragging");
  if (ctx.lastAt && ctx.now - ctx.lastAt < FRONT_COOLDOWN_MS) return skip("cooldown");
  const look = ctx.cursorSide < 0 ? "look_left" : "look_right";
  return { look };
}

// ============ memory.js ============
export const WARM_APPROACH_AT = 0.35;
export const WARMTH_DECAY_PER_SEC = 0.004;
export const WARM_BUMP: Record<string, Num> = { chat: 0.28, drag: 0.30, click: 0.10 };

const clamp01 = (v: unknown): Num => Math.max(0, Math.min(1, Number(v) || 0));

export function warmUp(warmth: unknown, kind: string): Num {
  const amount = WARM_BUMP[kind] || 0;
  return clamp01(clamp01(warmth) + amount);
}

export function stepWarmth(warmth: unknown, dtMs: unknown): Num {
  const dt = Math.max(0, Math.min(5000, Number(dtMs) || 0));
  return clamp01(clamp01(warmth) - (WARMTH_DECAY_PER_SEC * dt / 1000));
}

export function warmWantsApproach(warmth: unknown): boolean {
  return clamp01(warmth) >= WARM_APPROACH_AT;
}

// ============ gaze.js ============
export const LOOK_ANGLES = Object.freeze([
  0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5,
  180, 202.5, 225, 247.5, 270, 292.5, 315, 337.5,
]);
export const GAZE_PROX_MIN = 0.18;

export function gazeAngle(dx: Num, dy: Num): Num | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (dx === 0 && dy === 0) return null;
  const deg = Math.atan2(dx, -dy) * (180 / Math.PI);
  return ((deg % 360) + 360) % 360;
}

export function nearestAngleIndex(angles: unknown, angle: Num): Num {
  if (!Array.isArray(angles) || !angles.length || !Number.isFinite(angle)) return -1;
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < angles.length; i++) {
    const a = Number(angles[i]);
    if (!Number.isFinite(a)) continue;
    const raw = Math.abs(angle - a) % 360;
    const dist = raw > 180 ? 360 - raw : raw;
    if (dist < bestDist - 1e-9) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

export function pickLookIndex(looks: unknown, dx: Num, dy: Num): Num {
  if (!Array.isArray(looks) || !looks.length) return -1;
  const angle = gazeAngle(dx, dy);
  if (angle === null) return -1;
  const angles = looks.map((look: any) => (typeof look === "number" ? look : look && look.angle));
  return nearestAngleIndex(angles, angle);
}

// ============ work-area.js ============
function validArea(area: any): boolean {
  return !!(area && Number.isFinite(area.x) && Number.isFinite(area.y)
    && Number.isFinite(area.width) && Number.isFinite(area.height)
    && area.width > 0 && area.height > 0);
}

function inside(area: any, x: Num, y: Num): boolean {
  return x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;
}

function distToRect(area: any, x: Num, y: Num): Num {
  const dx = x < area.x ? area.x - x : (x > area.x + area.width ? x - area.x - area.width : 0);
  const dy = y < area.y ? area.y - y : (y > area.y + area.height ? y - area.y - area.height : 0);
  return Math.hypot(dx, dy);
}

export function pickWorkArea(areas: unknown, point: any, current: any): any {
  const list = Array.isArray(areas) ? areas.filter(validArea) : [];
  if (!list.length) return validArea(current) ? current : null;
  const x = point && Number.isFinite(point.x) ? point.x : NaN;
  const y = point && Number.isFinite(point.y) ? point.y : NaN;
  if (Number.isFinite(x) && Number.isFinite(y)) {
    const hit = list.find((a) => inside(a, x, y));
    if (hit) return hit;
    let best = list[0], bestDist = distToRect(best, x, y);
    for (const a of list.slice(1)) {
      const d = distToRect(a, x, y);
      if (d < bestDist) { best = a; bestDist = d; }
    }
    return best;
  }
  return validArea(current) ? current : list[0];
}

export function clampPetTarget(tx: Num, ty: Num, work: any, w: Num, h: Num): Point {
  if (!validArea(work)) return { x: tx, y: ty };
  const maxX = Math.max(work.x, work.x + work.width - w);
  const maxY = Math.max(work.y, work.y + work.height - h);
  return {
    x: Math.min(Math.max(tx, work.x), maxX),
    y: Math.min(Math.max(ty, work.y), maxY),
  };
}
