import { describe, expect, it } from 'vitest';
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PackSpecError } from '@xpet/pet-spec';
import { loadPack, defaultActionsFor } from './loader.ts';
import { loadActions } from './actions.ts';
import { resolveInside } from './paths.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(here, '../../../packs/test-pixel');

const PACK = {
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

function makePack(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pet-pack-'));
  writeFileSync(join(dir, 'pack.json'), JSON.stringify(PACK));
  mkdirSync(join(dir, 'persona'));
  for (const state of ['idle', 'walk', 'drag', 'drop']) {
    writeFileSync(join(dir, 'persona', `${state}.txt`), '你好\n');
  }
  return dir;
}

const SHA = 'a'.repeat(64);

function spriteManifest(schemaVersion = 2) {
  const sheet = (name: string) => ({
    file: `${name}.png`,
    width: 2560,
    height: 256,
    columns: 10,
    rows: 1,
    frames: [{ index: 0, sha256: SHA, x: 0, y: 0, w: 256, h: 256 }],
  });
  const state = (role: string) => ({
    role,
    fps: 8,
    loop: true,
    priority: 0,
    facing: 'front' as const,
    frames: 1,
  });
  return {
    schemaVersion,
    frameSize: { w: 256, h: 256 },
    padding: 0,
    columns: 10,
    sheetFormat: 'png',
    sheets: {
      idle: sheet('idle'),
      walk: sheet('walk'),
      drag: sheet('drag'),
      drop: sheet('drop'),
    },
    states: {
      idle: state('idle'),
      walk: state('move'),
      drag: state('drag'),
      drop: state('drop'),
    },
    roles: { idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' },
  };
}

function makeSpritesPack(manifest: unknown = spriteManifest()): string {
  const dir = makePack();
  mkdirSync(join(dir, 'sprites'));
  writeFileSync(join(dir, 'sprites', 'manifest.json'), JSON.stringify(manifest));
  for (const name of ['idle', 'walk', 'drag', 'drop']) {
    cpSync(resolve(FIXTURE, 'sprites', `${name}.png`), join(dir, 'sprites', `${name}.png`));
  }
  return dir;
}

function atlasManifest() {
  const state = (role: string, frameStart: number) => ({
    role, fps: 8, loop: true, priority: 0, facing: 'front' as const, frames: 1, frameStart,
  });
  const frame = (index: number, state: string, x: number, y: number) => ({
    index, state, stateIndex: 0, x, y, w: 256, h: 256, sha256: SHA,
  });
  return {
    format: 'xpet-single-atlas',
    formatVersion: 1,
    packId: 'test-pixel',
    skinId: null,
    atlas: {
      file: 'atlas.webp',
      format: 'webp',
      lossless: true,
      width: 512,
      height: 512,
      columns: 2,
      rows: 2,
      layout: 'packed',
      frameSize: { w: 256, h: 256 },
      padding: 0,
    },
    frameCount: 4,
    states: {
      idle: state('idle', 0),
      walk: state('move', 1),
      drag: state('drag', 2),
      drop: state('drop', 3),
    },
    roles: { idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' },
    frames: [
      frame(0, 'idle', 0, 0),
      frame(1, 'walk', 256, 0),
      frame(2, 'drag', 0, 256),
      frame(3, 'drop', 256, 256),
    ],
  };
}

/** loader 只读 WebP 头；测试里给一个 VP8X 头即可，不依赖 Python/Pillow。 */
function fakeWebpHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

function makeAtlasPack(): string {
  const dir = makePack();
  mkdirSync(join(dir, 'sprites'));
  writeFileSync(join(dir, 'sprites', 'atlas.json'), JSON.stringify(atlasManifest()));
  writeFileSync(join(dir, 'sprites', 'atlas.webp'), fakeWebpHeader(512, 512));
  return dir;
}

function copyFixture(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof PackSpecError) return error.issues[0]?.code;
    throw error;
  }
  return undefined;
}

describe('loader', () => {
  it('loads a pack and computes a stable digest', () => {
    const dir = makePack();
    try {
      const a = loadPack(dir);
      const b = loadPack(dir);
      expect(a.manifest.id).toBe('test-pixel');
      expect(a.files.length).toBe(5);
      expect(a.digest).toBe(b.digest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('changes the digest when file content changes', () => {
    const dir = makePack();
    try {
      const a = loadPack(dir);
      writeFileSync(join(dir, 'persona', 'idle.txt'), '再见\n');
      const b = loadPack(dir);
      expect(a.digest).not.toBe(b.digest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects path traversal', () => {
    const dir = makePack();
    try {
      expect(codeOf(() => resolveInside(dir, '../x.png'))).toBe('E_PATH');
      expect(codeOf(() => resolveInside(dir, '/etc/passwd'))).toBe('E_PATH');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects symlinks', () => {
    const dir = makePack();
    try {
      symlinkSync('/etc/hosts', join(dir, 'evil.txt'));
      expect(codeOf(() => loadPack(dir))).toBe('E_SYMLINK');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects pack.json symlinked outside the pack', () => {
    const outside = mkdtempSync(join(tmpdir(), 'pet-outside-'));
    const dir = mkdtempSync(join(tmpdir(), 'pet-pack-'));
    try {
      writeFileSync(join(outside, 'pack.json'), JSON.stringify(PACK));
      symlinkSync(join(outside, 'pack.json'), join(dir, 'pack.json'));
      expect(() => loadPack(dir)).toThrow(/符号链接/);
      expect(codeOf(() => loadPack(dir))).toBe('E_SYMLINK');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects intermediate directory symlinks even when the target is missing', () => {
    const outside = mkdtempSync(join(tmpdir(), 'pet-outside-'));
    const dir = makePack();
    try {
      symlinkSync(outside, join(dir, 'linkdir'));
      expect(codeOf(() => resolveInside(dir, 'linkdir/inner.txt'))).toBe('E_SYMLINK');
      expect(codeOf(() => loadPack(dir))).toBe('E_SYMLINK');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects unsupported file types', () => {
    const dir = makePack();
    try {
      writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\n');
      expect(codeOf(() => loadPack(dir))).toBe('E_EXT');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores macOS/Windows OS metadata files and directories', () => {
    const dir = makePack();
    try {
      writeFileSync(join(dir, '.DS_Store'), 'finder');
      writeFileSync(join(dir, 'persona', '.DS_Store'), 'finder');
      writeFileSync(join(dir, '._pack.json'), 'appledouble');
      writeFileSync(join(dir, 'Thumbs.db'), 'thumbs');
      mkdirSync(join(dir, '.Spotlight-V100'));
      writeFileSync(join(dir, '.Spotlight-V100', 'Store.db'), 'spotlight');
      const pack = loadPack(dir);
      expect(pack.files.map((f) => f.rel)).not.toContain('.DS_Store');
      expect(pack.files.map((f) => f.rel)).not.toContain('persona/.DS_Store');
      expect(pack.files.map((f) => f.rel)).not.toContain('._pack.json');
      expect(pack.files.map((f) => f.rel)).not.toContain('Thumbs.db');
      expect(pack.files.some((f) => f.rel.startsWith('.Spotlight-V100/'))).toBe(false);
      expect(pack.files.length).toBe(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('synthesizes default ring actions when a pack has no actions.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pet-pack-'));
    try {
      const animations = {
        ...PACK.animations,
        cheer: { fps: 12, loop: false, priority: 3, facing: 'front', next: 'idle' },
        look_left: { fps: 12, loop: false, priority: 2, facing: 'front', next: 'idle' },
        look_right: { fps: 12, loop: false, priority: 2, facing: 'front', next: 'idle' },
        interact: { fps: 12, loop: false, priority: 6, facing: 'front', next: 'idle' },
        crouch: { fps: 12, loop: false, priority: 3, facing: 'front', next: 'idle' },
        greet: { fps: 12, loop: false, priority: 7, facing: 'front', next: 'idle' },
        working: { fps: 12, loop: true, priority: 4, facing: 'front' },
      };
      writeFileSync(join(dir, 'pack.json'), JSON.stringify({ ...PACK, animations }));
      mkdirSync(join(dir, 'persona'));
      for (const state of Object.keys(animations)) {
        writeFileSync(join(dir, 'persona', `${state}.txt`), '你好\n');
      }
      const pack = loadPack(dir);
      expect(pack.actions.actions.map((a) => a.id)).toEqual([
        'cheer', 'look-away', 'nod', 'crouch', 'greet',
      ]);
      const look = pack.actions.actions.find((a) => a.id === 'look-away');
      expect(look && look.states).toEqual(['look_left', 'look_right']);
      expect(look && look.tags).toEqual(['click', 'ring']);
      expect(pack.actions.actions.every((a) => !a.states.includes('working'))).toBe(true);

      // 包自带 actions.json 时以包为准，不被默认动作覆盖。
      writeFileSync(join(dir, 'actions.json'), JSON.stringify({
        specVersion: 1,
        actions: [{ id: 'wave', label: '挥手', states: ['greet'], tags: ['click', 'ring'] }],
      }));
      const custom = loadPack(dir);
      expect(custom.actions.actions.map((a) => a.id)).toEqual(['wave']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps capricorn ring/click actions identical to the default external actions', () => {
    const cap = loadActions(resolve(here, '../../../packs/capricorn')).actions;
    const ext = defaultActionsFor({
      cheer: {}, look_left: {}, look_right: {}, interact: {}, crouch: {}, greet: {},
    }).actions;
    const ring = (list: typeof cap) => list.filter((a) => a.tags?.includes('ring'));
    const click = (list: typeof cap) => list.filter((a) => a.tags?.includes('click'));
    expect(ring(ext)).toEqual(ring(cap));
    expect(click(ext)).toEqual(click(cap));
    expect(ring(ext).map((a) => a.id)).toEqual(['cheer', 'look-away', 'nod', 'crouch', 'greet']);
    // rise/land 没有外部宠物等价状态：保留为显式动作，但不进星环/单击轮播。
    expect(cap.find((a) => a.id === 'rise')?.tags).toBeUndefined();
    expect(cap.find((a) => a.id === 'land')?.tags).toBeUndefined();
  });

  it('allows uppercase extensions such as .PNG', () => {
    const dir = makePack();
    try {
      writeFileSync(join(dir, 'idle.PNG'), 'png');
      const pack = loadPack(dir);
      expect(pack.files.map((f) => f.rel)).toContain('idle.PNG');
      expect(pack.files.length).toBe(6);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a pack that only contains pack.json (persona files missing)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pet-pack-'));
    try {
      writeFileSync(join(dir, 'pack.json'), JSON.stringify(PACK));
      expect(codeOf(() => loadPack(dir))).toBe('E_PERSONA_MISSING');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a multi-language pack missing one language', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pet-pack-'));
    try {
      const pack = { ...PACK, persona: { ...PACK.persona, languages: ['zh', 'en'] } };
      writeFileSync(join(dir, 'pack.json'), JSON.stringify(pack));
      mkdirSync(join(dir, 'persona'));
      for (const state of ['idle', 'walk', 'drag', 'drop']) {
        writeFileSync(join(dir, 'persona', `${state}.txt`), '你好\n');
      }
      let issues;
      try {
        loadPack(dir);
      } catch (error) {
        if (!(error instanceof PackSpecError)) throw error;
        issues = error.issues;
      }
      expect(issues?.map((i) => i.path)).toEqual([
        'persona/idle_en.txt',
        'persona/walk_en.txt',
        'persona/drag_en.txt',
        'persona/drop_en.txt',
      ]);
      expect(issues?.every((i) => i.code === 'E_PERSONA_MISSING')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a pack missing one state persona file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pet-pack-'));
    try {
      writeFileSync(join(dir, 'pack.json'), JSON.stringify(PACK));
      mkdirSync(join(dir, 'persona'));
      for (const state of ['idle', 'walk', 'drag']) {
        writeFileSync(join(dir, 'persona', `${state}.txt`), '你好\n');
      }
      let issues;
      try {
        loadPack(dir);
      } catch (error) {
        if (!(error instanceof PackSpecError)) throw error;
        issues = error.issues;
      }
      expect(issues?.map((i) => i.path)).toEqual(['persona/drop.txt']);
      expect(issues?.every((i) => i.code === 'E_PERSONA_MISSING')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects pack.json larger than 8MB before parsing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pet-pack-'));
    try {
      writeFileSync(join(dir, 'pack.json'), Buffer.alloc(8 * 1024 * 1024 + 1, 0x20));
      expect(codeOf(() => loadPack(dir))).toBe('E_FILE_SIZE');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads a valid 4-state sprite manifest with sheet files', () => {
    const dir = makeSpritesPack();
    try {
      const pack = loadPack(dir, { requireSprites: true });
      expect(pack.manifest.id).toBe('test-pixel');
      expect(pack.files.map((f) => f.rel)).toContain('sprites/walk.png');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a sprite manifest with schemaVersion 1', () => {
    const dir = makeSpritesPack(spriteManifest(1));
    try {
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_VERSION');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a sprite manifest whose sheet file is missing', () => {
    const dir = makeSpritesPack();
    try {
      rmSync(join(dir, 'sprites', 'walk.png'));
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_SHEET');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires sprites/manifest.json when requested', () => {
    const dir = makePack();
    try {
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_SPRITES');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requireSprites 时校验 PNG 头与 manifest 尺寸，并返回 sprites', () => {
    const root = FIXTURE;
    const loaded = loadPack(root, { requireSprites: true });
    expect(loaded.sprites?.schemaVersion).toBe(2);
    expect(loaded.files.some((f) => f.rel === 'sprites/idle.png')).toBe(true);
  });

  it('支持单图集包：一张 atlas.webp + atlas.json，并转成共享 asset 的 sheet 视图', () => {
    const dir = makeAtlasPack();
    try {
      const loaded = loadPack(dir, { requireSprites: true });
      expect(loaded.sprites?.sheets.idle?.file).toBe('atlas.webp');
      expect(loaded.sprites?.sheets.idle?.asset).toBe('single-atlas:atlas.webp');
      expect(loaded.sprites?.sheets.walk?.asset).toBe('single-atlas:atlas.webp');
      expect(loaded.sprites?.sheets.walk?.frames[0]?.x).toBe(256);
      expect(loaded.files.some((f) => f.rel === 'sprites/atlas.webp')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('单图集缺少 atlas.webp 时拒绝', () => {
    const dir = makeAtlasPack();
    try {
      rmSync(join(dir, 'sprites', 'atlas.webp'));
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_SHEET');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('单图集尺寸与 atlas.json 不符时拒绝', () => {
    const dir = makeAtlasPack();
    try {
      writeFileSync(join(dir, 'sprites', 'atlas.webp'), fakeWebpHeader(768, 512));
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_WEBP');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('单图集元数据非法时拒绝', () => {
    const dir = makeAtlasPack();
    try {
      const p = join(dir, 'sprites', 'atlas.json');
      const raw = JSON.parse(readFileSync(p, 'utf8'));
      delete raw.states.drop;
      writeFileSync(p, JSON.stringify(raw));
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_MISSING');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('拒绝伪装成 PNG 的 sheet', () => {
    const dir = copyFixture('xpet-bad-png-');
    try {
      writeFileSync(join(dir, 'sprites', 'idle.png'), 'not a png');
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_PNG');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('拒绝 PNG 尺寸与 manifest 不符', () => {
    const dir = copyFixture('xpet-bad-size-');
    try {
      // 改 IHDR 的 width（偏移 16）而不改 manifest；loader 只读头部，能抓到尺寸不符
      const buf = readFileSync(join(dir, 'sprites', 'walk.png'));
      buf.writeUInt32BE(1280, 16);
      writeFileSync(join(dir, 'sprites', 'idle.png'), buf);
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_PNG');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('帧 sha 被改但 source.digest 未同步时拒绝', () => {
    const dir = copyFixture('xpet-bad-digest-');
    try {
      const mf = join(dir, 'sprites', 'manifest.json');
      const raw = JSON.parse(readFileSync(mf, 'utf8'));
      raw.sheets.idle.frames[0].sha256 = 'f'.repeat(64);
      writeFileSync(mf, JSON.stringify(raw));
      expect(codeOf(() => loadPack(dir, { requireSprites: true }))).toBe('E_DIGEST');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects unparsable pack.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pet-pack-'));
    try {
      writeFileSync(join(dir, 'pack.json'), '{');
      expect(() => loadPack(dir)).toThrow(/pack\.json/);
      expect(codeOf(() => loadPack(dir))).toBe('E_JSON');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
