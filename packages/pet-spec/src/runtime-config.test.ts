import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildRuntimeConfig } from './runtime-config.ts';
import { validatePack } from './validate-pack.ts';
import type { EnvManifest, PackManifest } from './types.ts';
import { ENV_BEHAVIOR_KEYS } from './validate-env.ts';

const here = dirname(fileURLToPath(import.meta.url));

const loadTestPixelPack = (
  withDash = false,
  behaviors?: Record<string, unknown>,
  traits?: Record<string, number>,
) => {
  const animations: Record<string, unknown> = {
    idle: { role: 'idle', fps: 8, loop: true, priority: 0, facing: 'front' },
    walk: { role: 'move', fps: 10, loop: true, priority: 1, facing: 'front' },
    drag: { role: 'drag', fps: 8, loop: true, priority: 8, facing: 'front' },
    drop: { role: 'drop', fps: 8, loop: false, priority: 9, next: 'idle', facing: 'front' },
  };
  if (withDash) {
    animations.dash = { fps: 22, loop: false, priority: 4, next: 'walk', facing: 'left' };
  }
  const raw: Record<string, unknown> = {
    specVersion: 1, id: 'test-pixel', name: '像素测试', version: '0.0.1', runtimeConfigVersion: 1,
    canvas: { width: 256, height: 256, scale: 0.5 }, anchor: 'feet-center',
    animations,
    persona: { name: '方块', language: 'zh', dir: 'persona' },
    bubble: { enabled: false },
  };
  if (behaviors) raw.behaviors = behaviors;
  if (traits) raw.traits = traits;
  const result = validatePack(raw);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
};

const loadCapricornPack = () => {
  const packPath = resolve(here, '../../../packs/capricorn/pack.json');
  if (!existsSync(packPath)) {
    throw new Error(`缺少 packs/capricorn/pack.json，请先运行 pnpm pack:gen（期望路径：${packPath}）`);
  }
  const raw = JSON.parse(readFileSync(packPath, 'utf8'));
  const result = validatePack(raw);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
};

const pack = {
  specVersion: 1,
  id: 'test-pixel',
  name: '方块',
  version: '0.0.1',
  runtimeConfigVersion: 1,
  canvas: { width: 256, height: 256, scale: 0.5 },
  anchor: 'feet-center',
  animations: {
    idle: { role: 'idle', sheet: 'idle', fps: 8, loop: true, priority: 0, facing: 'front' },
    walk: { role: 'move', sheet: 'walk', fps: 10, loop: true, priority: 1, facing: 'front' },
    drag: { role: 'drag', sheet: 'drag', fps: 8, loop: true, priority: 8, facing: 'front' },
    drop: { role: 'drop', sheet: 'drop', fps: 8, loop: false, priority: 9, next: 'idle', facing: 'front' },
  },
  persona: { name: '方块', language: 'zh', dir: 'persona' },
  bubble: { enabled: false },
  behaviors: {
    idleTimeoutSec: 120,
    roam: { enabled: true, dashChance: 0.5, speedScale: 1 },
    mood: { enabled: false, actions: { happy: ['cheer', 'greet'] } },
  },
} as PackManifest;

const env = {
  specVersion: 1,
  id: 'late-night',
  name: '深夜',
  priority: 10,
  when: { time: [{ from: '23:00', to: '06:00' }] },
  override: {
    animations: { idle: { fps: 12 } },
    behaviors: { roam: { speedScale: 0.8 } },
    bubble: { enabled: true },
  },
} as EnvManifest;

describe('buildRuntimeConfig', () => {
  it('drops authoring fields and disables dash for a four-state pack', () => {
    const cfg = buildRuntimeConfig(pack);
    const idle = cfg.animations.idle as unknown as Record<string, unknown>;
    const behaviors = cfg.behaviors as unknown as {
      roam: { dashChance: number };
      mood: { actions: Record<string, string[]> };
      interactions: { clickReactions: string[] };
    };
    expect(idle.role).toBeUndefined();
    expect(idle.sheet).toBeUndefined();
    expect(behaviors.roam.dashChance).toBe(0);
    expect(behaviors.mood.actions.happy).toEqual([]);
    expect(Object.values(behaviors.mood.actions).every((a) => Array.isArray(a) && a.length === 0)).toBe(true);
    expect(behaviors.interactions).toEqual({ clickReactions: [] });
  });

  it('回退 Agent 语义状态：缺失时落到已有状态，不许静默失效', () => {
    const minimal = buildRuntimeConfig(pack);
    expect(minimal.stateFallbacks).toEqual({
      working: 'idle',
      waiting: 'idle',
      review: 'idle',
      failed: 'idle',
    });
    const rich = buildRuntimeConfig(loadCapricornPack());
    expect(rich.stateFallbacks).toEqual({
      working: 'interact',
      waiting: 'crouch',
      review: 'interact',
      failed: 'idle',
    });
  });

  it('包自己提供 Agent 语义状态时不再生成回退项', () => {
    const own = loadCapricornPack();
    own.animations.working = { fps: 8, loop: true, priority: 4, facing: 'front' };
    const cfg = buildRuntimeConfig(own);
    expect(cfg.animations.working).toBeDefined();
    expect(cfg.stateFallbacks).not.toHaveProperty('working');
  });

  it('applies env overrides in priority order', () => {
    const cfg = buildRuntimeConfig(pack, [env]);
    expect(cfg.animations.idle!.fps).toBe(12);
    const behaviors = cfg.behaviors as unknown as { roam: { speedScale: number } };
    expect(behaviors.roam.speedScale).toBe(0.8);
    expect((cfg.bubble as unknown as Record<string, unknown>).enabled).toBe(true);
  });

  it('keeps the walk animation frame floor in the runtime contract', () => {
    const cfg = buildRuntimeConfig(pack);
    const swim = (cfg.behaviors as unknown as { swim: { minFps: number } }).swim;
    // 位移锁相在低速时会把动画拖成慢动作，minFps 是渲染器的时间下限
    expect(swim.minFps).toBe(16);
  });

  it('keeps all seven click reactions for a full pack', () => {
    const full = structuredClone(pack);
    for (const state of ['cheer', 'look_left', 'look_right', 'rise', 'sink', 'interact', 'crouch', 'land', 'greet', 'sleep', 'dash']) {
      (full.animations as Record<string, unknown>)[state] = {
        fps: 10, loop: false, priority: 2, facing: 'front', next: 'idle',
      };
    }
    const cfg = buildRuntimeConfig(full);
    const behaviors = cfg.behaviors as unknown as { interactions: { clickReactions: string[] } };
    expect(behaviors.interactions.clickReactions).toEqual([
      'cheer', 'look_left', 'rise', 'interact', 'crouch', 'land', 'greet',
    ]);
  });

  it('throws when an env overrides an object behavior with a non-object', () => {
    const bad = { ...env, override: { behaviors: { roam: 5 } } } as unknown as EnvManifest;
    expect(() => buildRuntimeConfig(pack, [bad])).toThrow(/必须是对象/);
  });

  it('rejects env overrides for missing states', () => {
    const bad = structuredClone(env);
    bad.override.animations = { cheer: { fps: 5 } };
    expect(() => buildRuntimeConfig(pack, [bad])).toThrow();
  });

  it('rejects prototype keys as animation state overrides', () => {
    const bad = structuredClone(env);
    bad.override.animations = JSON.parse('{"__proto__":{"fps":1}}');
    expect(() => buildRuntimeConfig(pack, [bad])).toThrow();
  });

  it('does not pollute prototypes from nested behavior overrides', () => {
    const bad = structuredClone(env);
    bad.override.behaviors = JSON.parse('{"roam":{"__proto__":{"polluted":true}}}');
    const cfg = buildRuntimeConfig(pack, [bad]);
    expect((cfg.behaviors as unknown as { roam: Record<string, unknown> }).roam.polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('creates bubble from env override when the pack has none', () => {
    const noBubble = structuredClone(pack);
    delete noBubble.bubble;
    const cfg = buildRuntimeConfig(noBubble, [env]);
    expect((cfg.bubble as unknown as Record<string, unknown>).enabled).toBe(true);
  });

  it('applies same-priority envs in id order, later id wins', () => {
    const alpha = { ...structuredClone(env), id: 'alpha', priority: 5, override: { animations: { idle: { fps: 10 } } } };
    const beta = { ...structuredClone(env), id: 'beta', priority: 5, override: { animations: { idle: { fps: 20 } } } };
    const cfg = buildRuntimeConfig(pack, [beta, alpha]);
    expect(cfg.animations.idle!.fps).toBe(20);
  });

  it('stacks env overrides in ascending priority order', () => {
    const low = { ...structuredClone(env), id: 'low', priority: 1, override: { animations: { idle: { fps: 10 } } } };
    const high = { ...structuredClone(env), id: 'high', priority: 2, override: { animations: { idle: { fps: 20 } } } };
    const cfg = buildRuntimeConfig(pack, [high, low]);
    expect(cfg.animations.idle!.fps).toBe(20);
  });

  it('patchableKeys 与 ENV_BEHAVIOR_KEYS 一致', () => {
    const cfg = buildRuntimeConfig(pack);
    expect(cfg.patchableKeys).toEqual([...ENV_BEHAVIOR_KEYS]);
  });

  it('白名单内的 behavior 都有运行时默认值', () => {
    const behaviors = buildRuntimeConfig(loadTestPixelPack()).behaviors as Record<string, unknown>;
    for (const key of ENV_BEHAVIOR_KEYS) {
      expect(Object.hasOwn(behaviors, key)).toBe(true);
    }
  });

  it('最小包也输出完整运行时配置', () => {
    const minimalPack = loadTestPixelPack();
    const config = buildRuntimeConfig(minimalPack);
    expect(config.viewSets).toEqual({ enabled: false });
    expect(config.bubble).toEqual({ enabled: false });
    for (const key of ['idleTimeoutSec', 'roam', 'motion', 'micro', 'aware', 'tech', 'systemMonitor', 'facing', 'swim']) {
      expect(config.behaviors?.[key]).toBeDefined();
    }
    const behaviors = config.behaviors as unknown as {
      roam: { speedScale: number; dashChance: number };
      aware: { sampleMs: number };
      micro: { intervalMs: number[] };
    };
    // 无 dash 状态时 dashDisabled 强制 dashChance=0，这是既有设计而不是默认层失效
    expect(behaviors.roam).toMatchObject({ speedScale: 1.9, dashChance: 0 });
    expect(behaviors.aware.sampleMs).toBe(50);
    expect(behaviors.micro.intervalMs).toEqual([1500, 3600]);
    expect(config.animations.walk!.moveSpeed).toBe(48);
    expect(config.animations.walk!.swim).toEqual({ stridePx: 22.8, strokesPerLoop: 12 });
    expect(config.animations.walk!.phase).toEqual({ min: 0.62, max: 1.18 });
  });

  it('fills every behavior field the renderer reads without fallback', () => {
    // 用不声明 behaviors 的夹具：证明这些字段来自运行时默认层，而不是包自身兜底。
    const cfg = buildRuntimeConfig(loadTestPixelPack());
    expect(cfg.animations.walk!.moveSpeed).toBe(48);
    const b = cfg.behaviors as unknown as {
      roam: Record<string, unknown>; motion: Record<string, unknown>;
    };
    expect(b.roam.speedScale).toBe(1.9);
    for (const key of ['stepMin', 'stepMax', 'restMs', 'maxLegMs']) {
      expect(typeof b.roam[key]).toBe('number');
    }
    for (const key of ['easeDist', 'accelPx', 'brakePx']) {
      expect(typeof b.motion[key]).toBe('number');
    }
  });

  it('含 dash 状态时保留默认 dashChance 并补齐 dash 动画参数', () => {
    const config = buildRuntimeConfig(loadTestPixelPack(true));
    const behaviors = config.behaviors as unknown as {
      roam: { speedScale: number; dashChance: number };
    };
    expect(behaviors.roam).toMatchObject({ speedScale: 1.9, dashChance: 0.16 });
    expect(config.animations.dash).toMatchObject({
      moveSpeed: 210,
      swim: { stridePx: 47.73, strokesPerLoop: 6.2 },
      phase: { min: 1, max: 1 },
    });
  });

  it('capricorn 已提供的字段不被默认值覆盖', () => {
    const capricornPack = loadCapricornPack();
    const config = buildRuntimeConfig(capricornPack);
    const behaviors = config.behaviors as unknown as { facing: { profile: string } };
    expect(behaviors.facing.profile).toBe('packs/capricorn/source/pet-profile.json');
    expect(config.animations.walk!.swim).toEqual({ stridePx: 22.8, strokesPerLoop: 12 });
  });

  it('保留 pack 提供的非默认动画字段', () => {
    const source = loadTestPixelPack(true);
    Object.assign(source.animations.walk!, {
      moveSpeed: 60,
      swim: { stridePx: 30, strokesPerLoop: 9 },
      phase: { min: 0.3, max: 0.9 },
    });
    Object.assign(source.animations.dash!, {
      moveSpeed: 300,
      swim: { stridePx: 50, strokesPerLoop: 5 },
      phase: { min: 0.5, max: 0.9 },
    });
    const config = buildRuntimeConfig(source);
    expect(config.animations.walk).toMatchObject({
      moveSpeed: 60,
      swim: { stridePx: 30, strokesPerLoop: 9 },
      phase: { min: 0.3, max: 0.9 },
    });
    expect(config.animations.dash).toMatchObject({
      moveSpeed: 300,
      swim: { stridePx: 50, strokesPerLoop: 5 },
      phase: { min: 0.5, max: 0.9 },
    });
  });

  it('包与 env 都没有 bubble 时兜底为 enabled:false', () => {
    const noBubble = structuredClone(pack) as unknown as Record<string, unknown>;
    delete noBubble.bubble;
    const config = buildRuntimeConfig(noBubble as unknown as PackManifest);
    expect(config.bubble).toEqual({ enabled: false });
  });

  it('behaviors 未知键校验通过并透传到运行时配置', () => {
    const config = buildRuntimeConfig(loadTestPixelPack(false, { unknownKey: 1 }));
    expect((config.behaviors as Record<string, unknown>).unknownKey).toBe(1);
  });

  it('emits drive defaults and merges pack/env overrides', () => {
    const merged = loadTestPixelPack(false, { drives: { boredom: { chatterAt: 0.9 } } });
    const cfg = buildRuntimeConfig(merged);
    const drives = cfg.behaviors!.drives as Record<string, Record<string, number>>;
    expect(drives.patience!.baseCost).toBe(0.08);
    expect(drives.boredom!.chatterAt).toBe(0.9);
    expect(drives.boredom!.riseAfterMs).toBe(45000);

    const env = {
      specVersion: 1, id: 'drive-env', name: 'drives', priority: 1,
      when: { time: [{ from: '08:00', to: '09:00' }] },
      override: { behaviors: { drives: { boredom: { approachAt: 0.5 } } } },
    } as unknown as EnvManifest;
    const withEnv = buildRuntimeConfig(merged, [env], { specVersion: 1, actions: [] });
    const envDrives = withEnv.behaviors!.drives as Record<string, Record<string, number>>;
    expect(envDrives.boredom!.approachAt).toBe(0.5);
    expect(envDrives.patience!.baseCost).toBe(0.08);
  });
});

const traitsEnv = {
  specVersion: 1,
  id: 'override-idle',
  name: '覆盖入睡',
  priority: 10,
  when: { time: [{ from: '00:00', to: '23:59' }] },
  override: { behaviors: { idleTimeoutSec: 99 } },
} as EnvManifest;

describe('traits compose', () => {
  it('全 0.5 与不填 traits 严格相等，且输出不含 traits', () => {
    const plain = buildRuntimeConfig(loadTestPixelPack());
    const neutral = buildRuntimeConfig(
      loadTestPixelPack(false, undefined, {
        energy: 0.5, clinginess: 0.5, curiosity: 0.5, laziness: 0.5,
      }),
    );
    expect(neutral).toStrictEqual(plain);
    expect('traits' in neutral).toBe(false);
  });

  it('traits 先于 env，情境可覆盖', () => {
    const pack = loadTestPixelPack(false, { idleTimeoutSec: 8 }, { laziness: 1, energy: 1 });
    const cfg = buildRuntimeConfig(pack, [traitsEnv]);
    expect(cfg.behaviors?.idleTimeoutSec).toBe(99);
    const roam = cfg.behaviors?.roam as Record<string, unknown>;
    expect(roam.speedScale).toBeCloseTo(2.375);
  });

  it('idleTimeoutSec=0 不会被 traits 打开', () => {
    const pack = loadTestPixelPack(false, { idleTimeoutSec: 0 }, { laziness: 1 });
    const cfg = buildRuntimeConfig(pack);
    expect(cfg.behaviors?.idleTimeoutSec).toBe(0);
  });
});

const mulEnv = (id: string, priority: number, behaviors: Record<string, unknown>) => ({
  specVersion: 1,
  id,
  name: id,
  priority,
  when: { time: [{ from: '00:00', to: '23:59' }] },
  override: { mul: { behaviors } },
}) as EnvManifest;

describe('env mul layer', () => {
  it('applies after absolute overlays', () => {
    const env = {
      ...mulEnv('mul', 10, { roam: { speedScale: 0.5 } }),
      override: {
        behaviors: { roam: { speedScale: 2 } },
        mul: { behaviors: { roam: { speedScale: 0.5 } } },
      },
    } as EnvManifest;
    const roam = buildRuntimeConfig(loadTestPixelPack(), [env]).behaviors?.roam as Record<string, unknown>;
    expect(roam.speedScale).toBeCloseTo(1);
  });

  it('takes the highest-priority factor instead of compounding', () => {
    const cfg = buildRuntimeConfig(loadTestPixelPack(), [
      mulEnv('low', 10, { roam: { speedScale: 0.5 }, idleBubbleSec: 2 }),
      mulEnv('high', 20, { roam: { speedScale: 0.6 } }),
    ]);
    const roam = cfg.behaviors?.roam as Record<string, unknown>;
    expect(roam.speedScale).toBeCloseTo(1.9 * 0.6);
    // 低优先级环境单独定义的其它路径仍生效
    expect(cfg.behaviors?.idleBubbleSec).toBe(24);
  });

  it('keeps a zero base at zero', () => {
    const cfg = buildRuntimeConfig(
      loadTestPixelPack(false, { idleTimeoutSec: 0 }),
      [mulEnv('mul', 10, { idleTimeoutSec: 0.5 })],
    );
    expect(cfg.behaviors?.idleTimeoutSec).toBe(0);
  });

  it('multiplies the trait-adjusted value', () => {
    const cfg = buildRuntimeConfig(
      loadTestPixelPack(false, undefined, { energy: 1 }),
      [mulEnv('mul', 10, { roam: { speedScale: 0.8 } })],
    );
    const roam = cfg.behaviors?.roam as Record<string, unknown>;
    expect(roam.speedScale).toBeCloseTo(1.9 * 1.25 * 0.8);
  });
});

describe('persona address', () => {
  it('只在 address 存在时输出 petAddress', () => {
    const plain = loadTestPixelPack();
    expect('petAddress' in buildRuntimeConfig(plain)).toBe(false);
    const raw = loadTestPixelPack();
    const withAddress = { ...raw, persona: { ...raw.persona, address: '主人' } } as typeof raw;
    expect(buildRuntimeConfig(withAddress).petAddress).toBe('主人');
  });
});

describe('frame durations', () => {
  it('把逐帧时长原样带进 RuntimeAnimation，独立于平均 fps', () => {
    const raw = {
      ...pack,
      animations: {
        ...pack.animations,
        idle: {
          ...pack.animations.idle!,
          frameDurationsMs: [280, 110, 110, 140, 140, 320],
        },
      },
    };
    const validated = validatePack(raw);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    const cfg = buildRuntimeConfig(validated.value);
    expect(cfg.animations.idle?.frameDurationsMs).toEqual([280, 110, 110, 140, 140, 320]);
    expect(cfg.animations.idle?.fps).toBe(8);
    expect(cfg.animations.walk?.frameDurationsMs).toBeUndefined();
  });
});
