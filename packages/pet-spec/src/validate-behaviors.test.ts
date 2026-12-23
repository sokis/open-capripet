import { describe, expect, it } from 'vitest';
import type { Issue } from './errors.ts';
import { RUNTIME_BEHAVIOR_DEFAULTS } from './runtime-config.ts';
import {
  MICRO_ARRAYS,
  MICRO_NUMBERS,
  MOTION_NUMBERS,
  ROAM_NUMBERS,
  validateBehaviorLeaves,
} from './validate-behaviors.ts';

const numericKeys = (obj: Record<string, unknown>): string[] =>
  Object.entries(obj).filter(([, v]) => typeof v === 'number').map(([k]) => k).sort();

const arrayKeys = (obj: Record<string, unknown>): string[] =>
  Object.entries(obj).filter(([, v]) => Array.isArray(v)).map(([k]) => k).sort();

const check = (behaviors: Record<string, unknown>): Issue[] => {
  const issues: Issue[] = [];
  validateBehaviorLeaves(behaviors, 'behaviors', issues);
  return issues;
};

const defaults = RUNTIME_BEHAVIOR_DEFAULTS as unknown as Record<string, Record<string, unknown>>;

describe('behavior defaults vs validation tables', () => {
  it('roam/motion 的默认数值叶子与校验表键集合一致', () => {
    expect(Object.keys(ROAM_NUMBERS).sort()).toEqual(numericKeys(defaults.roam!));
    expect(Object.keys(MOTION_NUMBERS).sort()).toEqual(numericKeys(defaults.motion!));
  });

  it('micro 的默认数值/数组叶子与校验表键集合一致', () => {
    expect(Object.keys(MICRO_NUMBERS).sort()).toEqual(numericKeys(defaults.micro!));
    expect([...MICRO_ARRAYS].sort()).toEqual(arrayKeys(defaults.micro!));
  });
});

describe('比例字段区间', () => {
  it('拒绝越界的 roam/motion 比例', () => {
    expect(check({ roam: { dashChance: 1.2 } }).some((i) => i.code === 'E_BEHAVIOR_RANGE')).toBe(true);
    expect(check({ roam: { slopeMax: -0.1 } }).some((i) => i.code === 'E_BEHAVIOR_RANGE')).toBe(true);
    expect(check({ motion: { dashEndRatio: 1.5 } }).some((i) => i.code === 'E_BEHAVIOR_RANGE')).toBe(true);
    expect(check({ motion: { dashEndRatio: -0.5 } }).some((i) => i.code === 'E_BEHAVIOR_RANGE')).toBe(true);
    expect(check({ motion: { dashAccelPct: 0 } }).some((i) => i.code === 'E_BEHAVIOR_RANGE')).toBe(true);
    expect(check({ motion: { dashDecelPct: 1.2 } }).some((i) => i.code === 'E_BEHAVIOR_RANGE')).toBe(true);
  });

  it('默认值全部落在合法区间内', () => {
    expect(check({ roam: defaults.roam, motion: defaults.motion })).toEqual([]);
  });
});

describe('micro 时间窗口与安静时段', () => {
  it('拒绝非正数或倒置的时间窗口', () => {
    expect(check({ micro: { intervalMs: [-100, 100] } }).length).toBeGreaterThan(0);
    expect(check({ micro: { idleActionMs: [500, 100] } }).length).toBeGreaterThan(0);
    const reversed = check({ micro: { intervalMs: [500, 100] } });
    expect(reversed.some((i) => i.code === 'E_BEHAVIOR_RANGE' && i.path === 'behaviors.micro.intervalMs')).toBe(true);
  });

  it('拒绝超出 0-23 或非整数的 quietHours', () => {
    expect(check({ micro: { quietHours: [24, 6] } }).length).toBeGreaterThan(0);
    expect(check({ micro: { quietHours: [1.5, 6] } }).length).toBeGreaterThan(0);
  });

  it('合法的窗口与安静时段通过', () => {
    expect(check({
      micro: { intervalMs: [1500, 3600], idleActionMs: [5500, 13000], quietHours: [23, 6] },
    })).toEqual([]);
  });

  it('aware 至少校验 enabled 布尔', () => {
    expect(check({ aware: { enabled: 'yes' } }).some((i) => i.code === 'E_BEHAVIOR_TYPE')).toBe(true);
    expect(check({ aware: { enabled: false, sampleMs: 50 } })).toEqual([]);
  });
});
