import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PackSpecError, type ActionsFile, type PackManifest, type SpriteManifestV2 } from '@xpet/pet-spec';
import { loadExtension } from './extension.ts';
import type { LoadedPack } from './loader.ts';

/** 生成一个足以通过 readPngHeader 的 24 字节 PNG 头（不校验 CRC/像素）。 */
function pngHeader(w: number, h: number): Buffer {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

function webpHeader(w: number, h: number): Buffer {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(22, 4);
  b.write('WEBP', 8, 'ascii');
  b.write('VP8X', 12, 'ascii');
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
}

const BASE_PACK = {
  id: 'capricorn',
  animations: { idle: {}, walk: {}, drag: {}, drop: {} },
} as unknown as PackManifest;

const BASE_SPRITES = {
  schemaVersion: 2,
  frameSize: { w: 256, h: 256 },
  padding: 0,
  columns: 10,
  sheetFormat: 'png',
  sheets: {
    idle: { file: 'idle.png', width: 2560, height: 256, columns: 10, rows: 1, frames: [
      { index: 0, sha256: 'a'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
    ] },
    walk: { file: 'walk.png', width: 2560, height: 256, columns: 10, rows: 1, frames: [
      { index: 0, sha256: 'b'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
    ] },
  },
  states: {
    idle: { fps: 8, loop: true, priority: 0, facing: 'front', frames: 1 },
    walk: { fps: 10, loop: true, priority: 1, facing: 'front', frames: 1 },
  },
  roles: { idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' },
} as unknown as SpriteManifestV2;

const BASE_ACTIONS: ActionsFile = {
  specVersion: 1,
  actions: [{ id: 'wave', label: '挥手', states: ['idle'] }],
};

const BASE = {
  root: '/nonexistent',
  manifest: BASE_PACK,
  files: [],
  digest: '',
  sprites: BASE_SPRITES,
  interactions: {} as never,
  actions: BASE_ACTIONS,
} as unknown as LoadedPack;

const EXT_JSON = {
  specVersion: 1,
  id: 'poseidon-dlc',
  name: '海神资料片',
  version: '1.0.0',
  requires: { packId: 'capricorn' },
  sprites: 'sprites/manifest.json',
};

const EXT_SPRITES = {
  schemaVersion: 2,
  frameSize: { w: 256, h: 256 },
  padding: 0,
  columns: 10,
  sheetFormat: 'png',
  sheets: {
    poseidon: { file: 'poseidon.png', width: 2560, height: 256, columns: 10, rows: 1, frames: [
      { index: 0, sha256: 'c'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
    ] },
  },
  states: {
    poseidon: { fps: 12, loop: true, priority: 5, facing: 'front', frames: 1 },
  },
};

interface MakeOpts {
  ext?: Record<string, unknown>;
  sprites?: Record<string, unknown>;
  png?: Buffer | null;
  files?: Record<string, string>;
}

function makeExt(opts: MakeOpts = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'pet-ext-'));
  writeFileSync(join(dir, 'extension.json'), JSON.stringify({ ...EXT_JSON, ...opts.ext }));
  mkdirSync(join(dir, 'sprites'), { recursive: true });
  writeFileSync(join(dir, 'sprites', 'manifest.json'), JSON.stringify({ ...EXT_SPRITES, ...opts.sprites }));
  if (opts.png !== null) {
    writeFileSync(join(dir, 'sprites', 'poseidon.png'), opts.png ?? pngHeader(2560, 256));
  }
  for (const [rel, content] of Object.entries(opts.files ?? {})) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

function makeAtlasExt(image = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'pet-ext-atlas-'));
  writeFileSync(join(dir, 'extension.json'), JSON.stringify({
    ...EXT_JSON,
    sprites: 'sprites/atlas.json',
  }));
  mkdirSync(join(dir, 'sprites'), { recursive: true });
  writeFileSync(join(dir, 'sprites', 'atlas.json'), JSON.stringify({
    format: 'xpet-single-atlas',
    formatVersion: 1,
    packId: 'poseidon-dlc',
    skinId: null,
    atlas: {
      file: 'atlas.webp',
      format: 'webp',
      lossless: true,
      sha256: 'd'.repeat(64),
      width: 256,
      height: 256,
      columns: 1,
      rows: 1,
      layout: 'packed',
      frameSize: { w: 256, h: 256 },
      padding: 0,
    },
    frameCount: 1,
    states: {
      poseidon: {
        fps: 12, loop: true, priority: 5, facing: 'front', frames: 1, frameStart: 0,
      },
    },
    roles: {},
    frames: [
      { index: 0, state: 'poseidon', stateIndex: 0, x: 0, y: 0, w: 256, h: 256, sha256: 'c'.repeat(64) },
    ],
  }));
  if (image) writeFileSync(join(dir, 'sprites', 'atlas.webp'), webpHeader(256, 256));
  return dir;
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as PackSpecError).issues?.[0]?.code;
  }
  return undefined;
}

describe('loadExtension', () => {
  it('loads a valid extension and merges its new state', () => {
    const ext = loadExtension(BASE, 'poseidon-dlc', makeExt());
    expect(ext.manifest.id).toBe('poseidon-dlc');
    expect(ext.sprites.states.poseidon!.frames).toBe(1);
    expect(ext.merged.sheets.poseidon!.file).toBe('poseidon.png');
    expect(ext.merged.sheets.idle!.file).toBe('idle.png');
    expect(ext.actions.actions).toEqual([]);
    expect(ext.personaDir).toBeNull();
  });

  it('inherits base roles into the extension manifest', () => {
    const ext = loadExtension(BASE, 'poseidon-dlc', makeExt());
    expect(ext.sprites.roles).toEqual(BASE_SPRITES.roles);
  });

  it('loads a single-atlas extension with inherited roles and a unique asset key', () => {
    const ext = loadExtension(BASE, 'poseidon-dlc', makeAtlasExt());
    expect(ext.manifest.sprites).toBe('sprites/atlas.json');
    expect(ext.sprites.states.poseidon?.frames).toBe(1);
    expect(ext.sprites.sheets.poseidon?.file).toBe('atlas.webp');
    expect(ext.sprites.sheets.poseidon?.asset).toBe('extension:poseidon-dlc:atlas.webp');
    expect(ext.sprites.roles).toEqual(BASE_SPRITES.roles);
    expect(ext.merged.sheets.poseidon?.file).toBe('atlas.webp');
    expect(ext.merged.sheets.idle?.file).toBe('idle.png');
  });

  it('rejects a single-atlas extension without atlas.webp', () => {
    expect(codeOf(() => loadExtension(BASE, 'poseidon-dlc', makeAtlasExt(false))))
      .toBe('E_EXT_SHEET');
  });

  it('rejects an id that does not match its directory', () => {
    const dir = makeExt();
    expect(codeOf(() => loadExtension(BASE, 'other-id', dir))).toBe('E_EXT_ID');
  });

  it('rejects a mismatched requires.packId', () => {
    const dir = makeExt({ ext: { requires: { packId: 'test-pixel' } } });
    expect(codeOf(() => loadExtension(BASE, 'poseidon-dlc', dir))).toBe('E_EXT_REQUIRES');
  });

  it('rejects a state that already exists in the base pack', () => {
    const dir = makeExt({
      sprites: {
        sheets: { idle: { ...BASE_SPRITES.sheets.idle! } },
        states: { idle: { ...BASE_SPRITES.states.idle! } },
      },
    });
    expect(codeOf(() => loadExtension(BASE, 'poseidon-dlc', dir))).toBe('E_EXT_STATE_EXISTS');
  });

  it('rejects a missing sheet file', () => {
    const dir = makeExt({ png: null });
    expect(codeOf(() => loadExtension(BASE, 'poseidon-dlc', dir))).toBe('E_EXT_SHEET');
  });

  it('rejects a sheet whose PNG size disagrees with the manifest', () => {
    const dir = makeExt({ png: pngHeader(512, 256) });
    expect(codeOf(() => loadExtension(BASE, 'poseidon-dlc', dir))).toBe('E_EXT_PNG');
  });

  it('rejects an action id that collides with the base pack', () => {
    const actionsJson = JSON.stringify({ specVersion: 1, actions: [{ id: 'wave', label: '撞名', states: ['poseidon'] }] });
    const dir = makeExt({ ext: { actions: 'actions.json' }, files: { 'actions.json': actionsJson } });
    expect(codeOf(() => loadExtension(BASE, 'poseidon-dlc', dir))).toBe('E_EXT_ACTION');
  });

  it('rejects a behaviors key outside the whitelist', () => {
    const dir = makeExt({ ext: { behaviors: { notAllowed: 1 } } });
    expect(codeOf(() => loadExtension(BASE, 'poseidon-dlc', dir))).toBe('E_EXT_BEHAVIOR');
  });

  it('accepts a whitelisted behaviors override and loads extension actions', () => {
    const actionsJson = JSON.stringify({ specVersion: 1, actions: [{ id: 'surf', label: '冲浪', states: ['poseidon'] }] });
    const dir = makeExt({
      ext: { behaviors: { roam: { enabled: false } }, actions: 'actions.json' },
      files: { 'actions.json': actionsJson },
    });
    const ext = loadExtension(BASE, 'poseidon-dlc', dir);
    expect(ext.actions.actions.map((a) => a.id)).toEqual(['surf']);
  });

  it('validates a story and keeps its steps', () => {
    const actionsJson = JSON.stringify({
      specVersion: 1,
      actions: [{ id: 'poseidon', label: '海神', states: ['poseidon'] }],
    });
    const dir = makeExt({
      ext: { story: 'story.json', actions: 'actions.json' },
      files: {
        'actions.json': actionsJson,
        'story.json': JSON.stringify({
          specVersion: 1,
          intro: '深海的力量在沉睡。',
          steps: [
            { action: 'poseidon', line: '我是海王。', holdMs: 2400 },
            { action: 'wave' },
          ],
        }),
      },
    });
    const ext = loadExtension(BASE, 'poseidon-dlc', dir);
    expect(ext.story?.intro).toBe('深海的力量在沉睡。');
    expect(ext.story?.steps).toHaveLength(2);
    expect(ext.storyError).toBeNull();
  });

  it('keeps the extension usable when the story is broken', () => {
    const dir = makeExt({
      ext: { story: 'story.json' },
      files: { 'story.json': JSON.stringify({ specVersion: 1, steps: [{ action: 'nope' }] }) },
    });
    const ext = loadExtension(BASE, 'poseidon-dlc', dir);
    expect(ext.story).toBeNull();
    expect(ext.storyError).toContain('nope');
    expect(ext.sprites.states.poseidon).toBeTruthy();
  });

  it('keeps the extension usable when a story state does not belong to the action', () => {
    const dir = makeExt({
      ext: { story: 'story.json' },
      files: {
        'story.json': JSON.stringify({
          specVersion: 1,
          steps: [{ action: 'wave', state: 'poseidon' }],
        }),
      },
    });
    const ext = loadExtension(BASE, 'poseidon-dlc', dir);
    expect(ext.story).toBeNull();
    expect(ext.storyError).toContain('不属于动作');
  });

  it('rejects a story state that has no animation', () => {
    const actionsJson = JSON.stringify({
      specVersion: 1,
      actions: [{ id: 'ghost-act', label: '幽灵', states: ['ghost'] }],
    });
    const dir = makeExt({
      ext: { story: 'story.json', actions: 'actions.json' },
      files: {
        'actions.json': actionsJson,
        'story.json': JSON.stringify({
          specVersion: 1,
          steps: [{ action: 'ghost-act' }],
        }),
      },
    });
    const ext = loadExtension(BASE, 'poseidon-dlc', dir);
    expect(ext.story).toBeNull();
    expect(ext.storyError).toContain('没有动画');
  });

  it('rejects a story file larger than 64KB', () => {
    const dir = makeExt({
      ext: { story: 'story.json' },
      files: { 'story.json': 'x'.repeat(70 * 1024) },
    });
    const ext = loadExtension(BASE, 'poseidon-dlc', dir);
    expect(ext.story).toBeNull();
    expect(ext.storyError).toContain('65536');
  });
});
