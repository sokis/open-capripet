import { describe, expect, it } from 'vitest';
import {
  mergeExtensionManifest,
  validateExtension,
  validateExtensionAgainstPack,
} from './validate-extension.ts';
import type { PackManifest, SpriteManifestV2 } from './types.ts';

const ext = {
  specVersion: 1,
  id: 'poseidon-dlc',
  name: '海神资料片',
  version: '1.0.0',
  requires: { packId: 'capricorn' },
  sprites: 'sprites/manifest.json',
};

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

const pack = {
  animations: { idle: {}, walk: {} },
} as unknown as PackManifest;

/** 扩展只携带新增状态 poseidon，且不带 roles（由基础包继承）。 */
const extManifest = {
  schemaVersion: 2,
  frameSize: { w: 256, h: 256 },
  padding: 0,
  columns: 10,
  sheetFormat: 'png',
  sheets: {
    poseidon: { file: 'poseidon.png', width: 256, height: 256, columns: 10, rows: 1, frames: [
      { index: 0, sha256: 'c'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
    ] },
  },
  states: {
    poseidon: { fps: 12, loop: true, priority: 5, facing: 'front', frames: 1 },
  },
  roles: {},
} as unknown as SpriteManifestV2;

describe('validateExtension', () => {
  it('accepts a valid extension descriptor', () => {
    expect(validateExtension(ext).ok).toBe(true);
  });

  it('rejects a wrong specVersion', () => {
    const r = validateExtension({ ...ext, specVersion: 99 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_VERSION')).toBe(true);
  });

  it('rejects an invalid id', () => {
    const r = validateExtension({ ...ext, id: 'Bad ID' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_ID')).toBe(true);
  });

  it('requires a valid requires.packId', () => {
    const r = validateExtension({ ...ext, requires: {} });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_EXT_REQUIRES')).toBe(true);
  });

  it('requires sprites to be the fixed location', () => {
    const r = validateExtension({ ...ext, sprites: 'sprites/foo.json' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_PATH')).toBe(true);
  });

  it('accepts both the legacy manifest and single-atlas sprites paths', () => {
    expect(validateExtension({ ...ext, sprites: 'sprites/atlas.json' }).ok).toBe(true);
  });

  it('rejects a traversal persona path', () => {
    const r = validateExtension({ ...ext, persona: '../evil' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_PATH')).toBe(true);
  });

  it('accepts an optional story path and rejects unsafe paths', () => {
    expect(validateExtension({ ...ext, story: 'story.json' }).ok).toBe(true);
    expect(validateExtension({ ...ext, story: '../escape.json' }).ok).toBe(false);
    expect(validateExtension({ ...ext, story: 42 }).ok).toBe(false);
  });
});

describe('validateExtensionAgainstPack', () => {
  it('accepts an extension that only adds new states', () => {
    expect(validateExtensionAgainstPack(extManifest, base, pack)).toEqual([]);
  });

  it('rejects a state that already exists in the base pack', () => {
    const clash = {
      ...extManifest,
      sheets: { idle: base.sheets.idle! },
      states: { idle: base.states.idle! },
    } as unknown as SpriteManifestV2;
    const issues = validateExtensionAgainstPack(clash, base, pack);
    expect(issues.some((i) => i.code === 'E_EXT_STATE_EXISTS')).toBe(true);
  });

  it('rejects adding a new role', () => {
    const withRole = {
      ...extManifest,
      roles: { ...base.roles, mount: 'poseidon' },
    } as unknown as SpriteManifestV2;
    const issues = validateExtensionAgainstPack(withRole, base, pack);
    expect(issues.some((i) => i.code === 'E_EXT_ROLE')).toBe(true);
  });

  it('rejects changing an inherited role target', () => {
    const changed = {
      ...extManifest,
      roles: { ...base.roles, idle: 'walk' },
    } as unknown as SpriteManifestV2;
    const issues = validateExtensionAgainstPack(changed, base, pack);
    expect(issues.some((i) => i.code === 'E_EXT_ROLE')).toBe(true);
  });
});

describe('mergeExtensionManifest', () => {
  it('adds new states and keeps the base states', () => {
    const merged = mergeExtensionManifest(base, extManifest);
    expect(merged.sheets.poseidon!.file).toBe('poseidon.png');
    expect(merged.states.poseidon!.frames).toBe(1);
    expect(merged.sheets.idle!.file).toBe('idle.png');
    expect(merged.states.walk).toEqual(base.states.walk);
    expect(merged.roles).toEqual(base.roles);
  });

  it('drops the stale source fingerprint after merging', () => {
    const baseWithSource = { ...base, source: { digest: 'e'.repeat(64), frameCount: 2 } } as SpriteManifestV2;
    const merged = mergeExtensionManifest(baseWithSource, extManifest);
    expect(merged.source).toBeUndefined();
    expect(baseWithSource.source).toEqual({ digest: 'e'.repeat(64), frameCount: 2 });
  });

  it('keeps the base looks when merging an extension manifest', () => {
    const baseWithLooks = {
      ...base,
      looks: {
        file: 'atlas.webp',
        asset: 'single-atlas:atlas.webp',
        frames: [{ angle: 0, x: 0, y: 0, w: 256, h: 256 }],
      },
    } as SpriteManifestV2;
    const merged = mergeExtensionManifest(baseWithLooks, extManifest);
    expect(merged.looks).toEqual(baseWithLooks.looks);
    expect(merged.looks).not.toBe(baseWithLooks.looks);
    expect(merged.sheets.poseidon!.file).toBe('poseidon.png');
  });

  it('does not mutate its inputs', () => {
    const baseSnapshot = structuredClone(base);
    const extSnapshot = structuredClone(extManifest);
    const merged = mergeExtensionManifest(base, extManifest);
    expect(base).toEqual(baseSnapshot);
    expect(extManifest).toEqual(extSnapshot);
    expect(merged.sheets.poseidon).not.toBe(extManifest.sheets.poseidon);
  });
});
