import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildRuntimeConfig,
  mergeSkinManifest,
  planStates,
  validatePack,
  validateSkin,
  validateSpriteManifestV2,
  type PackManifest,
} from '@xpet/pet-spec';
import { loadPack } from './loader.ts';

const root = new URL('../../..', import.meta.url);
const packDir = fileURLToPath(new URL('packs/test-pixel', root));

function readFixture(url: URL, label: string): unknown {
  const path = fileURLToPath(url);
  if (!existsSync(path)) {
    throw new Error(`缺少 test-pixel 测试夹具：${label} 不存在（${path}）`);
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

const pack = readFixture(new URL('packs/test-pixel/pack.json', root), 'pack.json') as PackManifest;
const skin = readFixture(new URL('packs/test-pixel/skins/alt/skin.json', root), 'skins/alt/skin.json');
const baseManifest = readFixture(
  new URL('packs/test-pixel/sprites/manifest.json', root),
  'sprites/manifest.json',
);
const skinManifest = readFixture(
  new URL('packs/test-pixel/skins/alt/sprites/manifest.json', root),
  'skins/alt/sprites/manifest.json',
);

describe('test-pixel pack', () => {
  it('is a valid four-state pack', () => {
    const packResult = validatePack(pack);
    const skinResult = validateSkin(skin);
    expect(packResult.ok, packResult.ok ? '' : JSON.stringify(packResult.issues)).toBe(true);
    expect(skinResult.ok, skinResult.ok ? '' : JSON.stringify(skinResult.issues)).toBe(true);
  });

  it('loads with schema-only asset checks', () => {
    const loaded = loadPack(packDir);
    expect(loaded.manifest.id).toBe('test-pixel');
    const rels = loaded.files.map((f) => f.rel);
    expect(rels).toContain('persona/idle.txt');
    expect(rels).toContain('skins/alt/skin.json');
  });

  it('test-pixel 现在带真实 sheet，requireSprites 通过', () => {
    expect(() => loadPack(packDir, { requireSprites: true })).not.toThrow();
  });

  it('基础 manifest 完整，皮肤是合法子集且合并后只覆盖 idle', () => {
    const states = Object.keys(pack.animations);
    const baseResult = validateSpriteManifestV2(baseManifest, { states });
    expect(baseResult.ok, baseResult.ok ? '' : JSON.stringify(baseResult.issues)).toBe(true);
    if (!baseResult.ok) return;
    const base = baseResult.value;
    expect(Object.keys(base.states)).toHaveLength(4);
    expect(base.source?.frameCount).toBe(8);
    expect(Object.keys(base.roles).sort()).toEqual(['drag', 'drop', 'idle', 'move']);

    const skinResult = validateSpriteManifestV2(skinManifest, { states, allowSubset: true });
    expect(skinResult.ok, skinResult.ok ? '' : JSON.stringify(skinResult.issues)).toBe(true);
    if (!skinResult.ok) return;
    expect(Object.keys(skinResult.value.states)).toEqual(['idle']);

    const merged = mergeSkinManifest(base, skinResult.value);
    expect(merged.sheets.idle?.frames).toHaveLength(3);
    for (const state of ['walk', 'drag', 'drop']) {
      expect(merged.sheets[state]).toEqual(base.sheets[state]);
      expect(merged.states[state]).toEqual(base.states[state]);
    }
    expect(merged.roles).toEqual(base.roles);
  });

  it('resolves missing states into fallbacks', () => {
    const cfg = buildRuntimeConfig(pack);
    const plan = planStates(pack);
    expect(plan.dashDisabled).toBe(true);
    expect(cfg.animations.cheer).toBeUndefined();
    const behaviors = cfg.behaviors as unknown as { roam: { dashChance: number } };
    expect(behaviors.roam.dashChance).toBe(0);
  });
});
