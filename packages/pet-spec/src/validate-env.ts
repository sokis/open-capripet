import { issue, type Issue, type Validation } from './errors.ts';
import { isObject } from './guards.ts';
import { validateDrives } from './drives.ts';
import { validateBehaviorLeaves } from './validate-behaviors.ts';
import {
  PACK_ID_PATTERN,
  SPEC_VERSION,
  type EnvManifest,
  type PackManifest,
} from './types.ts';
import { resolveManifestKind } from './kind.ts';

const WHEN_KEYS = new Set(['time', 'date', 'weather', 'assistantScene']);
const OVERRIDE_KEYS = new Set(['animations', 'behaviors', 'bubble', 'skin', 'pack', 'mul']);
const MUL_LEAVES = new Set(['roam.speedScale', 'idleTimeoutSec', 'idleBubbleSec']);
const ANIM_KEYS = new Set(['fps', 'loop', 'priority']);
export const ENV_BEHAVIOR_KEYS = new Set([
  'idleTimeoutSec',
  'idleBubbleSec',
  'sleepAutoWakeSec',
  'roam',
  'motion',
  'micro',
  'aware',
  'drives',
]);
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const isPositive = (v: unknown): boolean =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;

function validateMul(raw: unknown): Issue[] {
  const base = 'override.mul';
  if (!isObject(raw)) return [issue(base, 'E_ENV_MUL', '必须是对象')];
  const issues: Issue[] = [];
  for (const key of Object.keys(raw)) {
    if (key !== 'behaviors') issues.push(issue(`${base}.${key}`, 'E_ENV_MUL', '只允许 behaviors'));
  }
  const behaviors = raw.behaviors;
  if (behaviors === undefined) return issues;
  if (!isObject(behaviors)) return [...issues, issue(`${base}.behaviors`, 'E_ENV_MUL', '必须是对象')];
  for (const [key, value] of Object.entries(behaviors)) {
    if (isObject(value)) {
      for (const [leaf, factor] of Object.entries(value)) {
        const path = `${base}.behaviors.${key}.${leaf}`;
        if (!MUL_LEAVES.has(`${key}.${leaf}`)) {
          issues.push(issue(path, 'E_ENV_MUL', '不在倍率白名单内'));
        } else if (!isPositive(factor)) {
          issues.push(issue(path, 'E_ENV_MUL', '必须是有限正数'));
        }
      }
      continue;
    }
    const path = `${base}.behaviors.${key}`;
    if (!MUL_LEAVES.has(key)) issues.push(issue(path, 'E_ENV_MUL', '不在倍率白名单内'));
    else if (!isPositive(value)) issues.push(issue(path, 'E_ENV_MUL', '必须是有限正数'));
  }
  return issues;
}

export function validateEnv(input: unknown, opts?: { path?: string }): Validation<EnvManifest> {
  const issues: Issue[] = [];
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_TYPE', 'env.json 必须是对象')] };
  }
  const kind = resolveManifestKind(input, 'env', issues, opts?.path);

  if (input.specVersion !== SPEC_VERSION) issues.push(issue('specVersion', 'E_VERSION', `必须为 ${SPEC_VERSION}`));
  if (typeof input.id !== 'string' || !PACK_ID_PATTERN.test(input.id)) {
    issues.push(issue('id', 'E_ID', 'id 必须匹配 ^[a-z0-9][a-z0-9-]{1,31}$'));
  }
  if (typeof input.name !== 'string' || !input.name) issues.push(issue('name', 'E_STRING', '必须是非空字符串'));
  if (typeof input.priority !== 'number' || !Number.isFinite(input.priority)) {
    issues.push(issue('priority', 'E_NUMBER', '必须是数字'));
  }
  if (
    input.minActiveMs !== undefined &&
    (typeof input.minActiveMs !== 'number' || !Number.isFinite(input.minActiveMs) || input.minActiveMs < 0)
  ) {
    issues.push(issue('minActiveMs', 'E_NUMBER', '必须是非负数字'));
  }

  const when = input.when;
  if (!isObject(when)) {
    issues.push(issue('when', 'E_WHEN', '必须是对象'));
  } else {
    const keys = Object.keys(when);
    if (keys.length === 0 || keys.some((k) => !WHEN_KEYS.has(k))) {
      issues.push(issue('when', 'E_WHEN', '只能包含 time/date/weather/assistantScene，且至少一项'));
    }
    if (when.time !== undefined) {
      const windows = when.time;
      if (!Array.isArray(windows) || windows.length === 0) {
        issues.push(issue('when.time', 'E_WHEN', '必须是非空数组'));
      } else {
        for (const w of windows) {
          if (
            !isObject(w) ||
            typeof w.from !== 'string' ||
            typeof w.to !== 'string' ||
            !TIME_RE.test(w.from) ||
            !TIME_RE.test(w.to) ||
            w.from === w.to
          ) {
            issues.push(issue('when.time', 'E_TIME', '需要 HH:MM 且 from !== to'));
          }
        }
      }
    }
    if (when.date !== undefined) {
      const rules = when.date;
      if (!Array.isArray(rules) || rules.length === 0) {
        issues.push(issue('when.date', 'E_WHEN', '必须是非空数组'));
      } else {
        for (const d of rules) {
          if (!isObject(d) || (d.month === undefined && d.day === undefined)) {
            issues.push(issue('when.date', 'E_DATE', '至少需要 month 或 day'));
          } else {
            if (d.month !== undefined && (typeof d.month !== 'number' || !Number.isFinite(d.month) || d.month < 1 || d.month > 12)) {
              issues.push(issue('when.date.month', 'E_DATE', 'month 必须在 1-12'));
            }
            if (d.day !== undefined && (typeof d.day !== 'number' || !Number.isFinite(d.day) || d.day < 1 || d.day > 31)) {
              issues.push(issue('when.date.day', 'E_DATE', 'day 必须在 1-31'));
            }
          }
        }
      }
    }
    for (const key of ['weather', 'assistantScene'] as const) {
      if (when[key] === undefined) continue;
      const arr = when[key];
      if (!Array.isArray(arr) || arr.length === 0 || arr.some((v) => typeof v !== 'string')) {
        issues.push(issue(`when.${key}`, 'E_WHEN', '必须是非空字符串数组'));
      }
    }
  }

  const override = input.override;
  if (!isObject(override) || Object.keys(override).length === 0) {
    issues.push(issue('override', 'E_OVERRIDE', '必须是非空对象'));
  } else {
    for (const key of Object.keys(override)) {
      if (!OVERRIDE_KEYS.has(key)) issues.push(issue(`override.${key}`, 'E_OVERRIDE', '不允许的覆盖项'));
    }
    if (override.animations !== undefined) {
      if (!isObject(override.animations)) {
        issues.push(issue('override.animations', 'E_OVERRIDE', '必须是对象'));
      } else {
        for (const [state, ov] of Object.entries(override.animations)) {
          if (!isObject(ov)) {
            issues.push(issue(`override.animations.${state}`, 'E_OVERRIDE', '必须是对象'));
            continue;
          }
          for (const key of Object.keys(ov)) {
            if (!ANIM_KEYS.has(key)) {
              issues.push(issue(`override.animations.${state}.${key}`, 'E_OVERRIDE', '只能覆盖 fps/loop/priority'));
            }
          }
          if (
            ov.fps !== undefined &&
            (typeof ov.fps !== 'number' || !Number.isFinite(ov.fps) || ov.fps <= 0)
          ) {
            issues.push(issue(`override.animations.${state}.fps`, 'E_NUMBER', '必须是有限正数'));
          }
          if (ov.loop !== undefined && typeof ov.loop !== 'boolean') {
            issues.push(issue(`override.animations.${state}.loop`, 'E_BOOL', '必须是布尔'));
          }
          if (ov.priority !== undefined && (typeof ov.priority !== 'number' || !Number.isFinite(ov.priority))) {
            issues.push(issue(`override.animations.${state}.priority`, 'E_NUMBER', '必须是数字'));
          }
        }
      }
    }
    if (override.behaviors !== undefined) {
      if (!isObject(override.behaviors)) {
        issues.push(issue('override.behaviors', 'E_OVERRIDE', '必须是对象'));
      } else {
        for (const [key, value] of Object.entries(override.behaviors)) {
          if (!ENV_BEHAVIOR_KEYS.has(key)) issues.push(issue(`override.behaviors.${key}`, 'E_OVERRIDE', '不允许的 behaviors 覆盖'));
          if (key === 'drives') issues.push(...validateDrives(value, 'override.behaviors.drives'));
        }
        // 标量键：有限非负数
        for (const key of ['idleTimeoutSec', 'idleBubbleSec', 'sleepAutoWakeSec'] as const) {
          const value = override.behaviors[key];
          if (value === undefined) continue;
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            issues.push(issue(`override.behaviors.${key}`, 'E_BEHAVIOR_NUMBER', '必须是有限数字'));
          } else if (value < 0) {
            issues.push(issue(`override.behaviors.${key}`, 'E_BEHAVIOR_RANGE', '必须是非负数'));
          }
        }
        // 对象键：先确认是对象，再校验已知叶子形状，避免运行期拿到 undefined/字符串。
        validateBehaviorLeaves(override.behaviors, 'override.behaviors', issues);
      }
    }
    if (override.bubble !== undefined && !isObject(override.bubble)) {
      issues.push(issue('override.bubble', 'E_OVERRIDE', '必须是对象'));
    }
    for (const key of ['skin', 'pack'] as const) {
      const v = override[key];
      if (v !== undefined && (typeof v !== 'string' || !PACK_ID_PATTERN.test(v))) {
        issues.push(issue(`override.${key}`, 'E_ID', '必须是合法 id'));
      }
    }
    if (override.mul !== undefined) issues.push(...validateMul(override.mul));
  }

  return issues.length === 0
    ? { ok: true, value: { ...(input as unknown as EnvManifest), kind: kind as NonNullable<EnvManifest['kind']> } }
    : { ok: false, issues };
}

export function validateEnvAgainstPack(env: EnvManifest, pack: PackManifest): Issue[] {
  const issues: Issue[] = [];
  for (const state of Object.keys(env.override.animations ?? {})) {
    if (!Object.hasOwn(pack.animations, state)) {
      issues.push(issue(`override.animations.${state}`, 'E_ENV_STATE', '状态不在包内'));
    }
  }
  // 白名单键在 buildRuntimeConfig 的默认层中一定存在，最小包无需显式声明 aware/motion 等。
  // 这里只做防御：调用方绕过 validateEnv 直接传未校验数据时，仍拒绝非白名单键。
  for (const key of Object.keys(env.override.behaviors ?? {})) {
    if (!ENV_BEHAVIOR_KEYS.has(key)) {
      issues.push(issue(`override.behaviors.${key}`, 'E_ENV_BEHAVIOR', '不是可覆盖的 behavior'));
    }
  }
  return issues;
}

export interface EnvContext {
  now: Date;
  scene?: string | null;
  weather?: string[];
}

const toMinute = (value: string): number => {
  const [h, m] = value.split(':');
  return Number(h) * 60 + Number(m);
};

function timeMatches(env: EnvManifest, now: Date): boolean {
  const windows = env.when.time;
  if (!windows) return true;
  const current = now.getHours() * 60 + now.getMinutes();
  return windows.some((w) => {
    const from = toMinute(w.from);
    const to = toMinute(w.to);
    return from <= to ? current >= from && current < to : current >= from || current < to;
  });
}

function dateMatches(env: EnvManifest, now: Date): boolean {
  const rules = env.when.date;
  if (!rules) return true;
  const month = now.getMonth() + 1;
  const day = now.getDate();
  return rules.some(
    (r) => (r.month === undefined || r.month === month) && (r.day === undefined || r.day === day),
  );
}

export function matchesEnv(env: EnvManifest, ctx: EnvContext): boolean {
  const hasCondition =
    env.when.time !== undefined ||
    env.when.date !== undefined ||
    env.when.weather !== undefined ||
    env.when.assistantScene !== undefined;
  if (!hasCondition) return false;
  if (!timeMatches(env, ctx.now)) return false;
  if (!dateMatches(env, ctx.now)) return false;
  if (env.when.weather && !env.when.weather.some((w) => ctx.weather?.includes(w))) return false;
  if (env.when.assistantScene && !ctx.scene) return false;
  if (env.when.assistantScene && !env.when.assistantScene.includes(ctx.scene as string)) return false;
  return true;
}
