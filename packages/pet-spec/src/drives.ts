import { issue, type Issue } from './errors.ts';
import { isObject } from './guards.ts';

export interface PatienceParams {
  baseCost: number;
  repeatCost: number;
  repeatWindowMs: number;
  refillPerSec: number;
  quietMs: number;
  withdrawAt: number;
}

export interface OverstimParams {
  windowMs: number;
  hits: number;
  minHits: number;
  annoyedMs: number;
  maxAnnoyedMs: number;
}

export interface BoredomParams {
  riseAfterMs: number;
  risePerSec: number;
  chatterAt: number;
  chatterGapMs: number;
  approachAt: number;
  approachCooldownMs: number;
  approachRushGraceMs: number;
  approachWalkPx: number;
  microScale: number;
  chainScale: number;
  dropOnInteract: number;
  postChatQuietMs: number;
}

export interface DrivesParams {
  patience: PatienceParams;
  overstim: OverstimParams;
  boredom: BoredomParams;
}

export const DRIVE_DEFAULTS: DrivesParams = {
  patience: {
    baseCost: 0.08, repeatCost: 0.06, repeatWindowMs: 20000, refillPerSec: 0.08, quietMs: 12000, withdrawAt: 0.4,
  },
  overstim: { windowMs: 2500, hits: 4, minHits: 2, annoyedMs: 4000, maxAnnoyedMs: 8000 },
  boredom: {
    riseAfterMs: 45000, risePerSec: 0.018, chatterAt: 0.6, chatterGapMs: 45000,
    approachAt: 0.85, approachCooldownMs: 30000, approachRushGraceMs: 2000, approachWalkPx: 80,
    microScale: 0.45, chainScale: 0.45, dropOnInteract: 0.35, postChatQuietMs: 8000,
  },
};

const GROUPS: Record<string, Set<string>> = {
  patience: new Set(['baseCost', 'repeatCost', 'repeatWindowMs', 'refillPerSec', 'quietMs', 'withdrawAt']),
  overstim: new Set(['windowMs', 'hits', 'minHits', 'annoyedMs', 'maxAnnoyedMs']),
  boredom: new Set([
    'riseAfterMs', 'risePerSec', 'chatterAt', 'chatterGapMs',
    'approachAt', 'approachCooldownMs', 'approachRushGraceMs', 'approachWalkPx',
    'microScale', 'chainScale', 'dropOnInteract', 'postChatQuietMs',
  ]),
};

const UNIT_RANGE = new Set([
  'patience.withdrawAt', 'boredom.chatterAt', 'boredom.approachAt', 'boredom.dropOnInteract',
]);

/** 校验 behaviors.drives：允许子集覆盖；未知分组/叶子拒绝；叶子为非负有限数字。 */
export function validateDrives(input: unknown, base = 'behaviors.drives'): Issue[] {
  if (!isObject(input)) return [issue(base, 'E_DRIVE_TYPE', '必须是对象')];
  const issues: Issue[] = [];
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(GROUPS, key)) issues.push(issue(`${base}.${key}`, 'E_DRIVE_KEY', `未知分组 ${key}`));
  }
  for (const [group, leaves] of Object.entries(GROUPS)) {
    const raw = input[group];
    if (raw === undefined) continue;
    if (!isObject(raw)) {
      issues.push(issue(`${base}.${group}`, 'E_DRIVE_TYPE', '必须是对象'));
      continue;
    }
    for (const [key, value] of Object.entries(raw)) {
      const path = `${base}.${group}.${key}`;
      if (!leaves.has(key)) {
        issues.push(issue(path, 'E_DRIVE_KEY', `未知字段 ${key}`));
        continue;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push(issue(path, 'E_DRIVE_NUMBER', '必须是有限数字'));
        continue;
      }
      if (UNIT_RANGE.has(`${group}.${key}`)) {
        if (value < 0 || value > 1) issues.push(issue(path, 'E_DRIVE_RANGE', '必须在 0..1'));
      } else if (value < 0) {
        issues.push(issue(path, 'E_DRIVE_NUMBER', '必须是非负有限数字'));
      }
    }
  }
  const over = isObject(input.overstim) ? input.overstim : null;
  if (over) {
    const hitsRaw = over.hits;
    const minRaw = over.minHits;
    if (typeof hitsRaw === 'number' && hitsRaw < 1) {
      issues.push(issue(`${base}.overstim.hits`, 'E_DRIVE_RANGE', '必须 ≥1'));
    }
    if (typeof minRaw === 'number' && minRaw < 1) {
      issues.push(issue(`${base}.overstim.minHits`, 'E_DRIVE_RANGE', '必须 ≥1'));
    }
    // 只写一侧时按运行时默认值补齐，再交叉判定，避免 minHits/hits 单边绕过。
    const comparable =
      (hitsRaw === undefined || typeof hitsRaw === 'number') &&
      (minRaw === undefined || typeof minRaw === 'number');
    const hits = typeof hitsRaw === 'number' ? hitsRaw : DRIVE_DEFAULTS.overstim.hits;
    const min = typeof minRaw === 'number' ? minRaw : DRIVE_DEFAULTS.overstim.minHits;
    if (comparable && min > hits) {
      issues.push(issue(`${base}.overstim.minHits`, 'E_DRIVE_RANGE', 'minHits 不能大于 hits'));
    }
  }
  return issues;
}
