import { describe, expect, it } from 'vitest';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PackSpecError } from '@xpet/pet-spec';
import { importPack, uninstallPack } from './importer.ts';
import { loadPack } from './loader.ts';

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

function makeSource(id = 'test-pixel'): string {
  const dir = mkdtempSync(join(tmpdir(), 'pet-src-'));
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({ ...PACK, id }));
  mkdirSync(join(dir, 'persona'));
  for (const state of ['idle', 'walk', 'drag', 'drop']) {
    writeFileSync(join(dir, 'persona', `${state}.txt`), '你好\n');
  }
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

describe('importer', () => {
  it('installs atomically and rejects duplicates', () => {
    const source = makeSource();
    const dest = mkdtempSync(join(tmpdir(), 'pet-dest-'));
    try {
      const loaded = importPack({ sourceDir: source, destRoot: dest, requireSprites: false });
      expect(loaded.manifest.id).toBe('test-pixel');
      expect(existsSync(join(dest, 'test-pixel', 'pack.json'))).toBe(true);
      expect(codeOf(() => importPack({ sourceDir: source, destRoot: dest, requireSprites: false }))).toBe('E_EXISTS');
    } finally {
      rmSync(source, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('refuses reserved ids', () => {
    const source = makeSource('capricorn');
    const dest = mkdtempSync(join(tmpdir(), 'pet-dest-'));
    try {
      expect(codeOf(() => importPack({ sourceDir: source, destRoot: dest, requireSprites: false }))).toBe('E_RESERVED');
    } finally {
      rmSync(source, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('uninstalls a user pack but not a reserved one', () => {
    const source = makeSource();
    const dest = mkdtempSync(join(tmpdir(), 'pet-dest-'));
    try {
      importPack({ sourceDir: source, destRoot: dest, requireSprites: false });
      uninstallPack({ id: 'test-pixel', destRoot: dest });
      expect(existsSync(join(dest, 'test-pixel'))).toBe(false);
      expect(codeOf(() => uninstallPack({ id: 'capricorn', destRoot: dest }))).toBe('E_RESERVED');
    } finally {
      rmSync(source, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('rejects traversal ids on uninstall', () => {
    const dest = mkdtempSync(join(tmpdir(), 'pet-dest-'));
    try {
      expect(codeOf(() => uninstallPack({ id: '../evil', destRoot: dest }))).toBe('E_ID');
    } finally {
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('reports PackSpecError and leaves no staging dir when destRoot is a file', () => {
    const source = makeSource();
    const parent = mkdtempSync(join(tmpdir(), 'pet-parent-'));
    try {
      const destRoot = join(parent, 'packs');
      writeFileSync(destRoot, 'not a directory');
      expect(() => importPack({ sourceDir: source, destRoot, requireSprites: false })).toThrow(
        PackSpecError,
      );
      expect(readdirSync(parent).filter((name) => name.startsWith('.tmp-'))).toEqual([]);
    } finally {
      rmSync(source, { recursive: true, force: true });
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('reports E_IO when uninstalling from a file root', () => {
    const parent = mkdtempSync(join(tmpdir(), 'pet-parent-'));
    try {
      const destRoot = join(parent, 'packs');
      writeFileSync(destRoot, 'not a directory');
      expect(codeOf(() => uninstallPack({ id: 'test-pixel', destRoot }))).toBe('E_IO');
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('reports E_NOT_FOUND when the pack is not installed', () => {
    const dest = mkdtempSync(join(tmpdir(), 'pet-dest-'));
    try {
      expect(codeOf(() => uninstallPack({ id: 'test-pixel', destRoot: dest }))).toBe('E_NOT_FOUND');
    } finally {
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('reports E_NOT_FOUND when the destination root is missing', () => {
    const missingRoot = mkdtempSync(join(tmpdir(), 'pet-missing-'));
    rmSync(missingRoot, { recursive: true, force: true });
    expect(codeOf(() => uninstallPack({ id: 'test-pixel', destRoot: missingRoot }))).toBe(
      'E_NOT_FOUND',
    );
  });

  it('keeps installed bytes identical to the source', () => {
    const source = makeSource();
    const dest = mkdtempSync(join(tmpdir(), 'pet-dest-'));
    try {
      const sourceDigest = loadPack(source).digest;
      const fromSource = importPack({ sourceDir: source, destRoot: dest, requireSprites: false });
      expect(existsSync(join(dest, 'test-pixel', 'persona', 'idle.txt'))).toBe(true);
      const fromDest = loadPack(join(dest, 'test-pixel'));
      expect(fromDest.digest).toBe(sourceDigest);
      expect(fromSource.digest).toBe(sourceDigest);
    } finally {
      rmSync(source, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('默认要求 sprites', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xpet-no-sprites-'));
    cpSync(FIXTURE, dir, { recursive: true });
    rmSync(join(dir, 'sprites'), { recursive: true, force: true });
    const dest = mkdtempSync(join(tmpdir(), 'xpet-dest-'));
    try {
      expect(codeOf(() => importPack({ sourceDir: dir, destRoot: dest }))).toBe('E_SPRITES');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('显式 requireSprites:false 只做结构导入', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xpet-no-sprites-'));
    cpSync(FIXTURE, dir, { recursive: true });
    rmSync(join(dir, 'sprites'), { recursive: true, force: true });
    const dest = mkdtempSync(join(tmpdir(), 'xpet-dest-'));
    try {
      expect(() =>
        importPack({ sourceDir: dir, destRoot: dest, requireSprites: false }),
      ).not.toThrow();
      expect(existsSync(join(dest, 'test-pixel', 'pack.json'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    }
  });
});
