import { describe, expect, it } from 'vitest';
import { resolveEnvTargets } from './targets.ts';
import type { EnvManifest } from './types.ts';

const env = (id: string, priority: number, override: EnvManifest['override']): EnvManifest => ({
  specVersion: 1,
  id,
  name: id,
  priority,
  when: { weather: ['rain'] },
  override,
});

const policy = {
  packMode: 'pinned' as const,
  activePack: 'capricorn',
  defaultPack: 'capricorn',
  skinMode: 'auto' as const,
  activeSkin: null,
};

describe('resolveEnvTargets', () => {
  it('pinned 包模式忽略情境换包并记录', () => {
    const r = resolveEnvTargets([env('a', 10, { pack: 'test-pixel' })], policy);
    expect(r.pack).toBe('capricorn');
    expect(r.ignoredPackEnvs).toEqual(['a']);
  });

  it('auto 包模式取最高优先级情境', () => {
    const r = resolveEnvTargets(
      [env('low', 1, { pack: 'a-pack' }), env('high', 20, { pack: 'b-pack' })],
      { ...policy, packMode: 'auto' },
    );
    expect(r.pack).toBe('b-pack');
    expect(r.ignoredPackEnvs).toEqual([]);
  });

  it('同优先级按 id 字典序后者生效', () => {
    const r = resolveEnvTargets(
      [env('aaa', 10, { pack: 'a-pack' }), env('bbb', 10, { pack: 'b-pack' })],
      { ...policy, packMode: 'auto' },
    );
    expect(r.pack).toBe('b-pack');
  });

  it('pinned 皮肤模式使用用户固定皮肤', () => {
    const r = resolveEnvTargets([env('a', 10, { skin: 'winter' })], {
      ...policy,
      skinMode: 'pinned',
      activeSkin: 'summer',
    });
    expect(r.skin).toBe('summer');
  });

  it('auto 皮肤模式取最高优先级情境皮肤', () => {
    const r = resolveEnvTargets(
      [env('low', 1, { skin: 'winter' }), env('high', 20, { skin: 'summer' })],
      policy,
    );
    expect(r.skin).toBe('summer');
  });

  it('auto 包模式无情境换包时回到 defaultPack（而非 activePack）', () => {
    const r = resolveEnvTargets([env('skin-only', 10, { skin: 'winter' })], {
      ...policy,
      packMode: 'auto',
      activePack: 'capricorn',
      defaultPack: 'fallback-pack',
    });
    expect(r.pack).toBe('fallback-pack');
  });

  it('auto 皮肤模式无情境皮肤时回到 null（忽略 activeSkin）', () => {
    const r = resolveEnvTargets([env('pack-only', 10, { pack: 'a-pack' })], {
      ...policy,
      skinMode: 'auto',
      activeSkin: 'summer',
    });
    expect(r.skin).toBeNull();
  });

  it('没有情境目标时回到默认包与基础皮肤', () => {
    const r = resolveEnvTargets([], policy);
    expect(r.pack).toBe('capricorn');
    expect(r.skin).toBeNull();
  });
});
