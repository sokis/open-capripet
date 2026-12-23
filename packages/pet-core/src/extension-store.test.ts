import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PackManifest, SpriteManifestV2 } from '@xpet/pet-spec';
import {
  installExtension,
  listExtensions,
  loadEnabledExtensions,
  loadExtensionStore,
  setExtensionEnabled,
  uninstallExtension,
} from './extension-store.ts';
import type { LoadedPack } from './loader.ts';

function pngHeader(w: number, h: number): Buffer {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

const BASE = {
  root: '/nonexistent',
  manifest: {
    id: 'capricorn',
    animations: { idle: {}, walk: {}, drag: {}, drop: {} },
  } as unknown as PackManifest,
  files: [],
  digest: '',
  sprites: {
    schemaVersion: 2,
    frameSize: { w: 256, h: 256 },
    padding: 0,
    columns: 10,
    sheetFormat: 'png',
    sheets: {
      idle: { file: 'idle.png', width: 2560, height: 256, columns: 10, rows: 1, frames: [
        { index: 0, sha256: 'a'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
      ] },
    },
    states: { idle: { fps: 8, loop: true, priority: 0, facing: 'front', frames: 1 } },
    roles: { idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' },
  } as unknown as SpriteManifestV2,
  interactions: {} as never,
  actions: { specVersion: 1, actions: [] },
} as unknown as LoadedPack;

function makeExt(id: string, stateName = 'poseidon'): string {
  const dir = mkdtempSync(join(tmpdir(), 'pet-ext-src-'));
  writeFileSync(
    join(dir, 'extension.json'),
    JSON.stringify({ specVersion: 1, id, name: id, version: '1.0.0', requires: { packId: 'capricorn' }, sprites: 'sprites/manifest.json' }),
  );
  mkdirSync(join(dir, 'sprites'), { recursive: true });
  writeFileSync(
    join(dir, 'sprites', 'manifest.json'),
    JSON.stringify({
      schemaVersion: 2,
      frameSize: { w: 256, h: 256 },
      padding: 0,
      columns: 10,
      sheetFormat: 'png',
      sheets: { [stateName]: { file: `${stateName}.png`, width: 2560, height: 256, columns: 10, rows: 1, frames: [
        { index: 0, sha256: 'c'.repeat(64), x: 0, y: 0, w: 256, h: 256 },
      ] } },
      states: { [stateName]: { fps: 12, loop: true, priority: 5, facing: 'front', frames: 1 } },
      roles: {},
    }),
  );
  writeFileSync(join(dir, 'sprites', `${stateName}.png`), pngHeader(2560, 256));
  return dir;
}

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('extension store', () => {
  it('round-trips enabled ids', () => {
    const file = join(tmp('pet-store-'), 'store.json');
    expect(loadExtensionStore(file)).toEqual({ version: 1, enabled: [] });
    setExtensionEnabled(file, 'a-dlc', true);
    setExtensionEnabled(file, 'b-dlc', true);
    setExtensionEnabled(file, 'a-dlc', false);
    expect(loadExtensionStore(file)).toEqual({ version: 1, enabled: ['b-dlc'] });
  });

  it('falls back to empty on a corrupt store', () => {
    const file = join(tmp('pet-store-'), 'store.json');
    writeFileSync(file, '{not json');
    expect(loadExtensionStore(file)).toEqual({ version: 1, enabled: [] });
  });
});

describe('listExtensions', () => {
  it('lists builtin and user extensions and lets user override builtin', () => {
    const builtin = tmp('pet-ext-builtin-');
    const user = tmp('pet-ext-user-');
    mkdirSync(join(builtin, 'sea'), { recursive: true });
    writeFileSync(join(builtin, 'sea', 'extension.json'), JSON.stringify({ id: 'sea', name: '内置海神', version: '1', requires: { packId: 'capricorn' } }));
    mkdirSync(join(user, 'sea'), { recursive: true });
    writeFileSync(join(user, 'sea', 'extension.json'), JSON.stringify({ id: 'sea', name: '用户海神', version: '2', requires: { packId: 'capricorn' } }));
    mkdirSync(join(user, 'sand'), { recursive: true });
    writeFileSync(join(user, 'sand', 'extension.json'), JSON.stringify({ id: 'sand', name: '沙滩', version: '1', requires: { packId: 'capricorn' } }));

    const list = listExtensions({ builtin, user }, { version: 1, enabled: ['sand'] });
    const byId = Object.fromEntries(list.map((e) => [e.id, e]));
    expect(byId.sea).toMatchObject({ name: '用户海神', builtin: false });
    expect(byId.sand).toMatchObject({ name: '沙滩', builtin: false, enabled: true });
  });
});

describe('install / uninstall', () => {
  it('installs a valid extension directory', () => {
    const src = makeExt('sea-dlc');
    const dest = tmp('pet-ext-dest-');
    const manifest = installExtension(src, dest, BASE);
    expect(manifest.id).toBe('sea-dlc');
    const list = listExtensions({ user: dest }, { version: 1, enabled: [] });
    expect(list.map((e) => e.id)).toEqual(['sea-dlc']);
  });

  it('rejects installing when an extension with the same id exists', () => {
    const src = makeExt('sea-dlc');
    const dest = tmp('pet-ext-dest-');
    installExtension(src, dest, BASE);
    expect(() => installExtension(makeExt('sea-dlc'), dest, BASE)).toThrow(/已安装/);
  });

  it('rejects a source tree containing a symlink', () => {
    const src = makeExt('sea-dlc');
    symlinkSync('/etc/hosts', join(src, 'sprites', 'link.png'));
    expect(() => installExtension(src, tmp('pet-ext-dest-'), BASE)).toThrow(/符号链接/);
  });

  it('uninstalls an installed extension', () => {
    const dest = tmp('pet-ext-dest-');
    installExtension(makeExt('sea-dlc'), dest, BASE);
    uninstallExtension(dest, 'sea-dlc');
    expect(listExtensions({ user: dest }, { version: 1, enabled: [] })).toEqual([]);
  });
});

describe('loadEnabledExtensions', () => {
  it('loads enabled extensions and isolates a broken one', () => {
    const user = tmp('pet-ext-user-');
    installExtension(makeExt('good'), user, BASE);
    // 直接放一个坏扩展目录（缺 sprites）
    mkdirSync(join(user, 'broken'), { recursive: true });
    writeFileSync(join(user, 'broken', 'extension.json'), JSON.stringify({ specVersion: 1, id: 'broken', name: '坏', version: '1', requires: { packId: 'capricorn' }, sprites: 'sprites/manifest.json' }));

    const { loaded, errors } = loadEnabledExtensions(BASE, { user }, { version: 1, enabled: ['good', 'broken', 'missing'] });
    expect(loaded.map((e) => e.id)).toEqual(['good']);
    expect(errors.map((e) => e.id).sort()).toEqual(['broken', 'missing']);
  });
});
