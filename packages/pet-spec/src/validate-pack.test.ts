import { describe, expect, it } from 'vitest';
import { validatePack } from './validate-pack.ts';

const minimal = {
  specVersion: 1,
  id: 'test-pixel',
  name: '方块',
  version: '0.0.1',
  runtimeConfigVersion: 1,
  canvas: { width: 256, height: 256, scale: 0.5 },
  anchor: 'feet-center',
  animations: {
    idle: { role: 'idle', fps: 8, loop: true, priority: 0, facing: 'front' },
    walk: { role: 'move', fps: 10, loop: true, priority: 1, facing: 'front' },
    drag: { role: 'drag', fps: 8, loop: true, priority: 8, facing: 'front' },
    drop: { role: 'drop', fps: 8, loop: false, priority: 9, next: 'idle', facing: 'front' },
  },
  persona: { name: '方块', language: 'zh', dir: 'persona' },
};

describe('validatePack', () => {
  it('accepts a minimal four-role pack', () => {
    const r = validatePack(minimal);
    expect(r.ok).toBe(true);
  });

  it('rejects a pack missing a required role', () => {
    const bad = structuredClone(minimal);
    delete (bad.animations as Record<string, unknown>).drag;
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_REQUIRED')).toBe(true);
  });

  it('rejects unknown state names', () => {
    const bad = structuredClone(minimal);
    (bad.animations as Record<string, unknown>).move = {
      fps: 8, loop: true, priority: 0, facing: 'front',
    };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_STATE')).toBe(true);
  });

  it('rejects move role on a non-walk state', () => {
    const bad = structuredClone(minimal);
    (bad.animations.walk as Record<string, unknown>).role = undefined;
    (bad.animations.idle as Record<string, unknown>).role = 'move';
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_ROLE')).toBe(true);
  });

  it('rejects enabled viewSets and wrong canvas', () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    bad.viewSets = { enabled: true };
    bad.canvas = { width: 128, height: 128, scale: 1 };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_VIEWSETS')).toBe(true);
      expect(r.issues.some((i) => i.code === 'E_CANVAS')).toBe(true);
    }
  });

  it('rejects dangling next', () => {
    const bad = structuredClone(minimal);
    (bad.animations.drop as Record<string, unknown>).next = 'nope';
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_NEXT')).toBe(true);
  });

  it('rejects next pointing at a prototype key', () => {
    const bad = structuredClone(minimal);
    (bad.animations.drop as Record<string, unknown>).next = 'constructor';
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_NEXT')).toBe(true);
  });

  it('rejects an optional state duplicating a required role', () => {
    const bad = structuredClone(minimal);
    (bad.animations as Record<string, unknown>).sleep = {
      role: 'idle', fps: 8, loop: true, priority: 2, facing: 'front',
    };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_ROLE_DUP')).toBe(true);
  });

  it('rejects an illegal role value', () => {
    const bad = structuredClone(minimal);
    (bad.animations as Record<string, unknown>).sleep = {
      role: 'jump', fps: 8, loop: true, priority: 2, facing: 'front',
    };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_ROLE')).toBe(true);
  });

  it('does not blame a valid state for a duplicate role on an unknown state', () => {
    const bad = structuredClone(minimal);
    (bad.animations as Record<string, unknown>).bogus = {
      role: 'idle', fps: 8, loop: true, priority: 2, facing: 'front',
    };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_STATE')).toBe(true);
      expect(r.issues.some((i) => i.code === 'E_ROLE_DUP')).toBe(false);
    }
  });

  it('rejects a persona dir escaping the pack', () => {
    const bad = structuredClone(minimal);
    (bad.persona as Record<string, unknown>).dir = '../evil';
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_PATH')).toBe(true);
  });

  it('rejects malformed swim and inverted phase', () => {
    const bad = structuredClone(minimal);
    (bad.animations.walk as Record<string, unknown>).swim = {
      stridePx: 'x', strokesPerLoop: 1,
    };
    (bad.animations.walk as Record<string, unknown>).phase = { min: 2, max: 1 };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_SWIM')).toBe(true);
      expect(r.issues.some((i) => i.code === 'E_PHASE')).toBe(true);
    }
  });

  it('rejects zero fps', () => {
    const bad = structuredClone(minimal);
    bad.animations.idle.fps = 0;
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_NUMBER')).toBe(true);
  });

  it('rejects non-finite state numbers', () => {
    const bad = structuredClone(minimal);
    bad.animations.idle.fps = Number.NaN;
    bad.animations.walk.priority = Number.NaN;
    (bad.animations.drag as Record<string, unknown>).moveSpeed = Number.POSITIVE_INFINITY;
    (bad.animations.drag as Record<string, unknown>).swim = {
      stridePx: Number.NaN, strokesPerLoop: 1,
    };
    (bad.animations.drop as Record<string, unknown>).phase = {
      min: 0, max: Number.POSITIVE_INFINITY,
    };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.filter((i) => i.code === 'E_NUMBER')).toHaveLength(3);
      expect(r.issues.some((i) => i.code === 'E_SWIM')).toBe(true);
      expect(r.issues.some((i) => i.code === 'E_PHASE')).toBe(true);
    }
  });

  it('accepts a negative finite priority', () => {
    const good = structuredClone(minimal);
    good.animations.idle.priority = -1;
    const r = validatePack(good);
    expect(r.ok).toBe(true);
  });

  it('rejects a non feet-center anchor', () => {
    const bad = structuredClone(minimal);
    (bad as Record<string, unknown>).anchor = 'center';
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_ANCHOR')).toBe(true);
  });

  it('rejects an empty animations object', () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    bad.animations = {};
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_ANIMATIONS')).toBe(true);
  });

  it('rejects a non-object root', () => {
    const r = validatePack([minimal]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_TYPE')).toBe(true);
  });

  it('rejects a non-object required state with E_TYPE but not E_REQUIRED', () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    (bad.animations as Record<string, unknown>).drop = null;
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_TYPE')).toBe(true);
      expect(r.issues.some((i) => i.code === 'E_REQUIRED')).toBe(false);
    }
  });

  it('rejects a non-positive canvas scale', () => {
    const bad = structuredClone(minimal);
    bad.canvas.scale = 0;
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_CANVAS')).toBe(true);
  });

  it('rejects a non-object known behavior entry', () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    bad.behaviors = { roam: 1 };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_BEHAVIOR' && i.path === 'behaviors.roam')).toBe(true);
      // 已报 E_BEHAVIOR 的组不应再由 helper 重复报 E_BEHAVIOR_TYPE
      expect(r.issues.some((i) => i.code === 'E_BEHAVIOR_TYPE' && i.path === 'behaviors.roam')).toBe(false);
    }
  });

  it('rejects a non-numeric behavior leaf', () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    bad.behaviors = { motion: { accelPx: 'x' } };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_BEHAVIOR_NUMBER' && i.path === 'behaviors.motion.accelPx')).toBe(true);
    }
  });

  it('rejects a non-numeric numeric behavior', () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    bad.behaviors = { idleTimeoutSec: -1 };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_BEHAVIOR' && i.path === 'behaviors.idleTimeoutSec')).toBe(true);
    }
  });

  it('passes unknown behavior keys through', () => {
    const good = structuredClone(minimal) as Record<string, unknown>;
    good.behaviors = { unknownKey: 1 };
    const r = validatePack(good);
    expect(r.ok).toBe(true);
  });

  it('accepts valid traits and ignores unknown keys', () => {
    const ok = structuredClone(minimal) as Record<string, unknown>;
    ok.traits = { energy: 0.2, playfulness: 99 };
    expect(validatePack(ok).ok).toBe(true);
  });

  it('rejects traits out of range with E_TRAITS', () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    bad.traits = { energy: 1.2 };
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_TRAITS' && i.path === 'traits.energy')).toBe(true);
    }
  });

  it('rejects non-object traits', () => {
    const bad = structuredClone(minimal) as Record<string, unknown>;
    bad.traits = null;
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === 'E_TRAITS' && i.path === 'traits')).toBe(true);
    }
  });

  it('accepts drives and rejects unknown drive keys', () => {
    const ok = validatePack({ ...minimal, behaviors: { drives: { boredom: { chatterAt: 0.9 } } } });
    expect(ok.ok).toBe(true);
    const bad = validatePack({ ...minimal, behaviors: { drives: { boredom: { nope: 1 } } } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.some((i) => i.code === 'E_DRIVE_KEY')).toBe(true);
  });

  it('reports a single behavior error for non-object drives', () => {
    const bad = validatePack({ ...minimal, behaviors: { drives: 1 } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.issues.filter((i) => i.path === 'behaviors.drives')).toHaveLength(1);
      expect(bad.issues.some((i) => i.code === 'E_BEHAVIOR')).toBe(true);
      expect(bad.issues.some((i) => i.code === 'E_DRIVE_TYPE')).toBe(false);
    }
  });

  it('accepts valid per-frame durations and rejects malformed ones', () => {
    type Mutable = { animations: Record<string, Record<string, unknown>> };
    const good = structuredClone(minimal) as unknown as Mutable;
    good.animations.idle!.frameDurationsMs = [280, 110, 110, 140, 140, 320];
    expect(validatePack(good).ok).toBe(true);

    const cases: Array<{ value: unknown; code: string; path: string }> = [
      { value: [], code: 'E_COUNT', path: 'animations.idle.frameDurationsMs' },
      { value: 'fast', code: 'E_TYPE', path: 'animations.idle.frameDurationsMs' },
      { value: { 0: 100 }, code: 'E_TYPE', path: 'animations.idle.frameDurationsMs' },
      { value: [0], code: 'E_NUMBER', path: 'animations.idle.frameDurationsMs[0]' },
      { value: [-5], code: 'E_NUMBER', path: 'animations.idle.frameDurationsMs[0]' },
      { value: [Number.NaN], code: 'E_NUMBER', path: 'animations.idle.frameDurationsMs[0]' },
      { value: [Number.POSITIVE_INFINITY], code: 'E_NUMBER', path: 'animations.idle.frameDurationsMs[0]' },
      { value: [60_001], code: 'E_NUMBER', path: 'animations.idle.frameDurationsMs[0]' },
    ];
    for (const c of cases) {
      const bad = structuredClone(minimal) as unknown as Mutable;
      bad.animations.idle!.frameDurationsMs = c.value;
      const r = validatePack(bad);
      expect(r.ok, JSON.stringify(c)).toBe(false);
      if (!r.ok) {
        expect(
          r.issues.some((i) => i.code === c.code && i.path === c.path),
          `期望 ${c.code} @${c.path}，实际 ${JSON.stringify(r.issues)}`,
        ).toBe(true);
      }
    }

    const huge = structuredClone(minimal) as unknown as Mutable;
    huge.animations.idle!.frameDurationsMs = Array.from({ length: 321 }, () => 100);
    const rh = validatePack(huge);
    expect(rh.ok).toBe(false);
    if (!rh.ok) expect(rh.issues.some((i) => i.code === 'E_COUNT')).toBe(true);
  });
});

describe('validatePack path kind', () => {
  it('缺省 kind 时按 path 推断', () => {
    const clone = structuredClone(minimal);
    delete (clone as { kind?: string }).kind;
    const r = validatePack(clone, { path: 'packs/demo/pack.json' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.kind).toBe('pack');
  });
});
