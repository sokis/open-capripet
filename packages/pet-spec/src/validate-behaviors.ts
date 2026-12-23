import { issue, type Issue } from './errors.ts';
import { isObject } from './guards.ts';

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

interface NumberRule {
  test: (value: number) => boolean;
  message: string;
}

const NON_NEGATIVE: NumberRule = { test: (v) => v >= 0, message: '必须是非负数' };
const POSITIVE: NumberRule = { test: (v) => v > 0, message: '必须大于 0' };
const UNIT_INTERVAL: NumberRule = { test: (v) => v >= 0 && v <= 1, message: '必须在 0 到 1 之间' };
const UNIT_INTERVAL_POSITIVE: NumberRule = { test: (v) => v > 0 && v <= 1, message: '必须大于 0 且不超过 1' };

export const ROAM_NUMBERS: Record<string, NumberRule> = {
  restMs: NON_NEGATIVE,
  maxLegMs: POSITIVE,
  stepMin: NON_NEGATIVE,
  stepMax: POSITIVE,
  slopeMax: UNIT_INTERVAL,
  speedScale: POSITIVE,
  pauseAfterInteractMs: NON_NEGATIVE,
  edgePeekPx: NON_NEGATIVE,
  dashChance: UNIT_INTERVAL,
};

export const MOTION_NUMBERS: Record<string, NumberRule> = {
  accelPx: POSITIVE,
  brakePx: POSITIVE,
  easeDist: POSITIVE,
  turnMs: NON_NEGATIVE,
  // 冲刺包络的分段比例会直接做除数，0 会算出 NaN；上限 1 防止超过整段时长。
  dashAccelPct: UNIT_INTERVAL_POSITIVE,
  dashDecelPct: UNIT_INTERVAL_POSITIVE,
  dashEndRatio: UNIT_INTERVAL,
};

export const MICRO_NUMBERS: Record<string, NumberRule> = {
  noRepeat: NON_NEGATIVE,
  chainMax: NON_NEGATIVE,
  boredAfterMs: NON_NEGATIVE,
};

export const MICRO_ARRAYS = ['intervalMs', 'idleActionMs', 'quietHours'] as const;

/** 两个时间窗口：元素为正数且第一个不大于第二个。quietHours 另按一天的小时数校验。 */
const MICRO_WINDOWS = new Set<string>(['intervalMs', 'idleActionMs']);

const BEHAVIOR_GROUPS = ['roam', 'motion', 'micro', 'aware'] as const;

function checkBooleans(
  group: Record<string, unknown>,
  path: string,
  keys: readonly string[],
  issues: Issue[],
): void {
  for (const key of keys) {
    const value = group[key];
    if (value !== undefined && typeof value !== 'boolean') {
      issues.push(issue(`${path}.${key}`, 'E_BEHAVIOR_TYPE', '必须是布尔'));
    }
  }
}

function checkNumbers(
  group: Record<string, unknown>,
  path: string,
  rules: Record<string, NumberRule>,
  issues: Issue[],
): void {
  for (const [key, rule] of Object.entries(rules)) {
    const value = group[key];
    if (value === undefined) continue;
    if (!isFiniteNumber(value)) {
      issues.push(issue(`${path}.${key}`, 'E_BEHAVIOR_NUMBER', '必须是有限数字'));
    } else if (!rule.test(value)) {
      issues.push(issue(`${path}.${key}`, 'E_BEHAVIOR_RANGE', rule.message));
    }
  }
}

/**
 * 校验 behaviors 中渲染器会直接读取的已知组（roam/motion/micro/aware）的叶子形状。
 * 只校验已知键，未知叶子原样放行；调用方应传入已确认是对象的 behaviors。
 */
export function validateBehaviorLeaves(
  behaviors: Record<string, unknown>,
  base: string,
  issues: Issue[],
): void {
  for (const key of BEHAVIOR_GROUPS) {
    const group = behaviors[key];
    if (group === undefined) continue;
    const path = `${base}.${key}`;
    if (!isObject(group)) {
      issues.push(issue(path, 'E_BEHAVIOR_TYPE', '必须是对象'));
      continue;
    }
    if (key === 'aware') {
      // 叶子较多且门禁不依赖关键数值，只校验对象形状与 enabled 开关。
      checkBooleans(group, path, ['enabled'], issues);
      continue;
    }
    if (key === 'roam') {
      checkBooleans(group, path, ['enabled'], issues);
      checkNumbers(group, path, ROAM_NUMBERS, issues);
      // stepMax >= stepMin 只在同一个对象内比较：env/pack 未同时给出两者时不推断合并默认层的值，
      // 因此「只覆盖 stepMin、stepMax 取默认」的情况这里有意放行（默认层另行保证合法）。
      // 两边都合法时再比大小，避免和上面的范围错误叠成两条噪音。
      if (
        isFiniteNumber(group.stepMin) &&
        isFiniteNumber(group.stepMax) &&
        group.stepMax > 0 &&
        group.stepMax < group.stepMin
      ) {
        issues.push(issue(`${path}.stepMax`, 'E_BEHAVIOR_RANGE', '必须大于等于 stepMin'));
      }
    } else if (key === 'motion') {
      checkNumbers(group, path, MOTION_NUMBERS, issues);
    } else {
      checkBooleans(group, path, ['enabled'], issues);
      checkNumbers(group, path, MICRO_NUMBERS, issues);
      for (const leaf of MICRO_ARRAYS) {
        const value = group[leaf];
        if (value === undefined) continue;
        if (!Array.isArray(value) || value.length !== 2) {
          issues.push(issue(`${path}.${leaf}`, 'E_BEHAVIOR_TYPE', '必须是长度 2 的数字数组'));
        } else if (!value.every(isFiniteNumber)) {
          issues.push(issue(`${path}.${leaf}`, 'E_BEHAVIOR_NUMBER', '必须由有限数字组成'));
        } else if (MICRO_WINDOWS.has(leaf)) {
          const [from, to] = value as number[];
          if (from! <= 0 || to! <= 0) {
            issues.push(issue(`${path}.${leaf}`, 'E_BEHAVIOR_RANGE', '时间窗口必须为正数'));
          } else if (from! > to!) {
            issues.push(issue(`${path}.${leaf}`, 'E_BEHAVIOR_RANGE', '第一个值不能大于第二个'));
          }
        } else if ((value as number[]).some((v) => !Number.isInteger(v) || v < 0 || v > 23)) {
          issues.push(issue(`${path}.${leaf}`, 'E_BEHAVIOR_RANGE', '必须是 0-23 的整数'));
        }
      }
    }
  }
}
