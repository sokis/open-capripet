import { describe, expect, it } from 'vitest';
import type { Issue } from './errors.ts';
import { matchesEnv, validateEnv, validateEnvAgainstPack } from './validate-env.ts';
import type { EnvManifest, PackManifest } from './types.ts';

/** 断言校验失败并返回 issues，避免 if 包裹导致断言空转。 */
const rejectionIssues = (input: unknown): Issue[] => {
  const r = validateEnv(input);
  expect(r.ok).toBe(false);
  return r.ok ? [] : r.issues;
};

const env = {
  specVersion: 1,
  id: 'late-night',
  name: '深夜',
  priority: 20,
  minActiveMs: 120000,
  when: { time: [{ from: '23:00', to: '06:00' }] },
  override: {
    animations: { idle: { fps: 12 } },
    behaviors: { roam: { speedScale: 0.8 } },
  },
} as EnvManifest;

const pack = {
  specVersion: 1,
  id: 'test-pixel',
  name: '方块',
  version: '0.0.1',
  runtimeConfigVersion: 1,
  canvas: { width: 256, height: 256, scale: 0.5 },
  anchor: 'feet-center',
  animations: { idle: { fps: 8, loop: true, priority: 0, facing: 'front' } },
  persona: { name: '方块', language: 'zh', dir: 'persona' },
  behaviors: { roam: { dashChance: 0.5 } },
} as PackManifest;

describe('env', () => {
  it('accepts a valid env', () => {
    expect(validateEnv(env).ok).toBe(true);
  });

  it('accepts drives overrides and rejects bad drive values', () => {
    const ok = validateEnv({ ...env, override: { behaviors: { drives: { patience: { quietMs: 2000 } } } } });
    expect(ok.ok).toBe(true);
    const bad = validateEnv({ ...env, override: { behaviors: { drives: { boredom: { chatterAt: 2 } } } } });
    expect(bad.ok).toBe(false);
  });

  it('rejects empty conditions and structural overrides', () => {
    const bad = structuredClone(env) as unknown as Record<string, unknown>;
    bad.when = {};
    bad.override = { animations: { idle: { facing: 'left' } } };
    const r = validateEnv(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_WHEN')).toBe(true);
      expect(r.issues.some((i) => i.code === 'E_OVERRIDE')).toBe(true);
    }
  });

  it('matches overnight time windows', () => {
    expect(matchesEnv(env, { now: new Date(2026, 10, 25, 23, 30) })).toBe(true);
    expect(matchesEnv(env, { now: new Date(2026, 10, 25, 3, 0) })).toBe(true);
    expect(matchesEnv(env, { now: new Date(2026, 10, 25, 12, 0) })).toBe(false);
  });

  it('requires all present condition kinds to match', () => {
    const both = { ...env, when: { ...env.when, assistantScene: ['rest'] } } as EnvManifest;
    expect(matchesEnv(both, { now: new Date(2026, 10, 25, 23, 30), scene: 'work' })).toBe(false);
    expect(matchesEnv(both, { now: new Date(2026, 10, 25, 23, 30), scene: 'rest' })).toBe(true);
  });

  it('never matches an env with empty conditions', () => {
    const empty = { ...env, when: {} } as EnvManifest;
    expect(matchesEnv(empty, { now: new Date(2026, 10, 25, 23, 30) })).toBe(false);
  });

  it('rejects overriding a missing state but allows default-backed behaviors', () => {
    const badEnv = { ...env, override: { animations: { cheer: { fps: 5 } } } } as EnvManifest;
    const issues = validateEnvAgainstPack(badEnv, pack);
    expect(issues.some((i) => i.code === 'E_ENV_STATE')).toBe(true);
    // pack 未显式声明 aware，但运行时默认层提供，因此允许覆盖
    const awareEnv = { ...env, override: { behaviors: { aware: { sampleMs: 120 } } } } as EnvManifest;
    expect(validateEnvAgainstPack(awareEnv, pack)).toEqual([]);
  });

  it('rejects prototype-chain keys as states or behaviors', () => {
    const stateEnv = { ...env, override: { animations: { constructor: { fps: 5 } } } } as EnvManifest;
    expect(validateEnvAgainstPack(stateEnv, pack).some((i) => i.code === 'E_ENV_STATE')).toBe(true);
    const behaviorEnv = { ...env, override: { behaviors: { constructor: {} } } } as EnvManifest;
    expect(validateEnvAgainstPack(behaviorEnv, pack).some((i) => i.code === 'E_ENV_BEHAVIOR')).toBe(true);
  });

  it('reports full path for animation override type errors', () => {
    const badEnv = { ...env, override: { animations: { idle: { fps: 'fast' } } } };
    const r = validateEnv(badEnv);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.path === 'override.animations.idle.fps')).toBe(true);
    }
  });

  it('rejects non-finite date numbers', () => {
    const bad = { ...env, when: { date: [{ month: NaN }] } } as EnvManifest;
    const r = validateEnv(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_DATE')).toBe(true);
    }
  });

  it('enforces finite positive fps in animation overrides', () => {
    for (const fps of [0, -1, Number.NaN]) {
      const r = validateEnv({ ...env, override: { animations: { idle: { fps } } } });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.issues.some((i) => i.code === 'E_NUMBER')).toBe(true);
      }
    }
  });

  it('enforces finite numbers for priority and minActiveMs', () => {
    const cases = [
      { ...env, priority: Number.NaN },
      { ...env, minActiveMs: Number.NaN },
      { ...env, override: { animations: { idle: { priority: Number.NaN } } } },
    ];
    for (const bad of cases) {
      const r = validateEnv(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.issues.some((i) => i.code === 'E_NUMBER')).toBe(true);
      }
    }
  });

  it('matches weather when any listed value is present', () => {
    const weatherEnv = { ...env, when: { weather: ['rain', 'snow'] } } as EnvManifest;
    const now = new Date(2026, 10, 25, 12, 0);
    expect(matchesEnv(weatherEnv, { now, weather: ['rain'] })).toBe(true);
    expect(matchesEnv(weatherEnv, { now, weather: ['snow'] })).toBe(true);
    expect(matchesEnv(weatherEnv, { now, weather: ['clear'] })).toBe(false);
  });

  it('matches date rules with wildcard month or day', () => {
    const byMonth = { ...env, when: { date: [{ month: 11 }] } } as EnvManifest;
    expect(matchesEnv(byMonth, { now: new Date(2026, 10, 5, 12, 0) })).toBe(true);
    expect(matchesEnv(byMonth, { now: new Date(2026, 9, 5, 12, 0) })).toBe(false);
    const byDay = { ...env, when: { date: [{ day: 25 }] } } as EnvManifest;
    expect(matchesEnv(byDay, { now: new Date(2026, 10, 25, 12, 0) })).toBe(true);
    expect(matchesEnv(byDay, { now: new Date(2026, 11, 25, 12, 0) })).toBe(true);
  });

  it('rejects invalid skin and pack ids', () => {
    for (const key of ['skin', 'pack'] as const) {
      const r = validateEnv({ ...env, override: { [key]: 'Bad_Id' } });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.issues.some((i) => i.code === 'E_ID')).toBe(true);
      }
    }
  });

  it('rejects behaviors outside the whitelist', () => {
    const r = validateEnv({ ...env, override: { behaviors: { mood: {} } } });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_OVERRIDE')).toBe(true);
    }
  });

  it('accepts a whitelisted mul layer', () => {
    expect(validateEnv({
      ...env,
      override: { mul: { behaviors: { roam: { speedScale: 0.8 }, idleTimeoutSec: 0.65, idleBubbleSec: 2 } } },
    }).ok).toBe(true);
  });

  it('rejects mul keys outside the whitelist', () => {
    const cases = [
      { idleTimeoutSec: 1, extra: true },
      { roam: { speedScale: 0.8, maxLegMs: 0.5 } },
      { sleepAutoWakeSec: 2 },
    ];
    for (const behaviors of cases) {
      const r = validateEnv({ ...env, override: { mul: { behaviors } } });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.issues.some((i) => i.code === 'E_ENV_MUL')).toBe(true);
      }
    }
  });

  it('rejects non-positive and non-numeric mul factors', () => {
    for (const factor of [0, -1, '0.5', Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = validateEnv({
        ...env,
        override: { mul: { behaviors: { idleBubbleSec: factor } } },
      });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.issues.some((i) => i.code === 'E_ENV_MUL' && i.path === 'override.mul.behaviors.idleBubbleSec')).toBe(true);
      }
    }
  });

  it('rejects malformed behavior leaves instead of leaking them to runtime defaults', () => {
    const cases = [
      { roam: null },
      { roam: 5 },
      { roam: { restMs: 'x' } },
      { roam: { stepMax: 0 } },
      { roam: { stepMin: 400, stepMax: 100 } },
      { micro: { intervalMs: [1] } },
    ];
    for (const behaviors of cases) {
      const r = validateEnv({ ...env, override: { behaviors } });
      expect(r.ok).toBe(false);
    }
    const zeroStep = rejectionIssues({ ...env, override: { behaviors: { roam: { stepMax: 0 } } } });
    expect(zeroStep.some((i) => i.code === 'E_BEHAVIOR_RANGE' && i.path === 'override.behaviors.roam.stepMax')).toBe(true);
    const inverted = rejectionIssues({ ...env, override: { behaviors: { roam: { stepMin: 400, stepMax: 100 } } } });
    expect(inverted.some((i) => i.code === 'E_BEHAVIOR_RANGE' && i.path === 'override.behaviors.roam.stepMax')).toBe(true);
    const bad = rejectionIssues({ ...env, override: { behaviors: { roam: { restMs: 'x' } } } });
    expect(bad.some((i) => i.code === 'E_BEHAVIOR_NUMBER' && i.path === 'override.behaviors.roam.restMs')).toBe(true);
    const shortArray = rejectionIssues({ ...env, override: { behaviors: { micro: { intervalMs: [1] } } } });
    expect(shortArray.some((i) => i.code === 'E_BEHAVIOR_TYPE' && i.path === 'override.behaviors.micro.intervalMs')).toBe(true);
    const negative = rejectionIssues({ ...env, override: { behaviors: { idleTimeoutSec: -1 } } });
    expect(negative.some((i) => i.code === 'E_BEHAVIOR_RANGE' && i.path === 'override.behaviors.idleTimeoutSec')).toBe(true);
  });

  it('accepts a partial valid behavior override', () => {
    const r = validateEnv({
      ...env,
      override: {
        behaviors: {
          roam: { restMs: 3000 },
          motion: { accelPx: 600 },
          micro: { intervalMs: [1000, 2000] },
        },
      },
    });
    expect(r.ok).toBe(true);
    // stepMin 与 stepMax 相等是合法边界
    const equalStep = validateEnv({
      ...env,
      override: { behaviors: { roam: { stepMin: 100, stepMax: 100 } } },
    });
    expect(equalStep.ok).toBe(true);
  });

  it('rejects mul that is not an object or has unknown top keys', () => {
    const notObject = validateEnv({ ...env, override: { mul: 1 } } as unknown as Record<string, unknown>);
    expect(!notObject.ok && notObject.issues.some((i) => i.code === 'E_ENV_MUL')).toBe(true);
    const extra = validateEnv({ ...env, override: { mul: { animations: {} } } } as unknown as Record<string, unknown>);
    expect(!extra.ok && extra.issues.some((i) => i.code === 'E_ENV_MUL' && i.path === 'override.mul.animations')).toBe(true);
  });
});
