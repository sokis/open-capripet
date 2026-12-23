import { describe, expect, it } from 'vitest';
import { validateSkin, validateSkinAgainstPack } from './validate-skin.ts';
import { mergeSkinManifest } from './validate-skin.ts';
import type { PackManifest, SpriteManifestV2 } from './types.ts';

const skin = { specVersion: 1, id: 'alt', name: '测试皮肤', sprites: 'sprites/manifest.json' };

const base = {
  schemaVersion: 2,
  frameSize: { w: 256, h: 256 },
  padding: 0,
  columns: 10,
  sheetFormat: 'png',
  sheets: {
    idle: { file: 'idle.png', width: 256, height: 256, columns: 10, rows: 1, frames: [
      { index: 0, sha256: 'a'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
    ] },
    walk: { file: 'walk.png', width: 256, height: 256, columns: 10, rows: 1, frames: [
      { index: 0, sha256: 'b'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
    ] },
  },
  states: {
    idle: { fps: 8, loop: true, priority: 0, facing: 'front', frames: 1 },
    walk: { fps: 10, loop: true, priority: 1, facing: 'front', frames: 1 },
  },
  roles: { idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' },
} as unknown as SpriteManifestV2;

const skinManifest = {
  ...base,
  sheets: {
    idle: {
      ...base.sheets.idle!,
      file: 'skin-idle.png',
      width: 512,
      frames: [
        { index: 0, sha256: 'c'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
        { index: 1, sha256: 'd'.repeat(64), x: 256, y: 0, w: 256, h: 256 },
      ],
    },
  },
  states: { idle: { fps: 8, loop: true, priority: 0, facing: 'front', frames: 2 } },
} as unknown as SpriteManifestV2;

describe('skin', () => {
  it('accepts a valid skin descriptor', () => {
    expect(validateSkin(skin).ok).toBe(true);
  });

  it('rejects a skin with a traversal path', () => {
    const r = validateSkin({ ...skin, sprites: '../x/manifest.json' });
    expect(r.ok).toBe(false);
  });

  it('rejects a skin whose sprites path is not the fixed location', () => {
    const r = validateSkin({ ...skin, sprites: 'sprites/foo.json' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_PATH')).toBe(true);
  });

  it('merges a partial skin over the base manifest', () => {
    const merged = mergeSkinManifest(base, skinManifest);
    expect(merged.sheets.idle!.file).toBe('skin-idle.png');
    expect(merged.sheets.idle!.frames.length).toBe(2);
    expect(merged.states.idle!.frames).toBe(2);
    expect(merged.sheets.walk!.file).toBe('walk.png');
    expect(merged.states.walk).toEqual(base.states.walk);
  });

  it('does not mutate its inputs', () => {
    const baseSnapshot = structuredClone(base);
    const skinSnapshot = structuredClone(skinManifest);
    const merged = mergeSkinManifest(base, skinManifest);
    expect(base).toEqual(baseSnapshot);
    expect(skinManifest).toEqual(skinSnapshot);
    expect(merged.sheets.walk).not.toBe(base.sheets.walk);
  });

  it('drops the stale source fingerprint after merging', () => {
    const baseWithSource = {
      ...base,
      source: { digest: 'e'.repeat(64), frameCount: 2 },
    } as SpriteManifestV2;
    const merged = mergeSkinManifest(baseWithSource, skinManifest);
    expect(merged.source).toBeUndefined();
    expect(merged.sheets.idle!.file).toBe('skin-idle.png');
    expect(merged.sheets.walk!.file).toBe('walk.png');
    expect(merged.roles).toEqual(base.roles);
    expect(baseWithSource.source).toEqual({ digest: 'e'.repeat(64), frameCount: 2 });
  });
});

describe('validateSkinAgainstPack', () => {
  const pack = { animations: { idle: {} } } as unknown as PackManifest;

  const baseWith = (state: {
    swim?: { stridePx: number; strokesPerLoop: number };
    moveSpeed?: number;
  }): SpriteManifestV2 =>
    ({
      ...base,
      states: { ...base.states, idle: { ...base.states.idle!, ...state } },
    }) as SpriteManifestV2;

  const skinWith = (
    baseManifest: SpriteManifestV2,
    state: { swim?: { stridePx: number; strokesPerLoop: number }; moveSpeed?: number },
  ): SpriteManifestV2 =>
    ({
      ...baseManifest,
      sheets: { idle: base.sheets.idle! },
      states: { idle: { ...baseManifest.states.idle!, ...state } },
    }) as SpriteManifestV2;

  it('treats swim as equal regardless of key order', () => {
    const baseManifest = baseWith({ swim: { stridePx: 22.8, strokesPerLoop: 12 } });
    const skinManifest2 = skinWith(baseManifest, {
      swim: { strokesPerLoop: 12, stridePx: 22.8 },
    });
    expect(validateSkinAgainstPack(skinManifest2, baseManifest, pack)).toEqual([]);
  });

  it('rejects any differing swim field', () => {
    const baseManifest = baseWith({ swim: { stridePx: 22.8, strokesPerLoop: 12 } });
    const skinManifest2 = skinWith(baseManifest, {
      swim: { stridePx: 23.0, strokesPerLoop: 12 },
    });
    const issues = validateSkinAgainstPack(skinManifest2, baseManifest, pack);
    expect(issues.some((i) => i.path === 'states.idle.swim' && i.code === 'E_SKIN_META')).toBe(true);
  });

  it('rejects swim present on only one side', () => {
    const baseManifest = baseWith({ swim: { stridePx: 22.8, strokesPerLoop: 12 } });
    const skinManifest2 = {
      ...baseManifest,
      sheets: { idle: base.sheets.idle! },
      states: { idle: { ...baseManifest.states.idle!, swim: undefined } },
    } as SpriteManifestV2;
    const issues = validateSkinAgainstPack(skinManifest2, baseManifest, pack);
    expect(issues.some((i) => i.path === 'states.idle.swim' && i.code === 'E_SKIN_META')).toBe(true);
  });

  it('rejects a differing moveSpeed', () => {
    const baseManifest = baseWith({ moveSpeed: 48 });
    const skinManifest2 = skinWith(baseManifest, { moveSpeed: 49 });
    const issues = validateSkinAgainstPack(skinManifest2, baseManifest, pack);
    expect(issues.some((i) => i.path === 'states.idle.moveSpeed' && i.code === 'E_SKIN_META')).toBe(true);
  });
});
