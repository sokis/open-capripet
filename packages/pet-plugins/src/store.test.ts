import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadStore, saveStore, setEnabledEntry } from './store.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pet-plugin-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('store', () => {
  it('损坏状态视为空且不抛错', () => {
    const f = join(tmp(), 'store.json');
    writeFileSync(f, '{bad json');
    expect(loadStore(f)).toEqual({ version: 1, plugins: [] });
  });

  it('保存并读回启用状态', () => {
    const f = join(tmp(), 'store.json');
    const store = { version: 1 as const, plugins: [{ id: 'a', enabled: true, installedAt: 'x', mainHash: 'h' }] };
    saveStore(f, store);
    expect(loadStore(f)).toEqual(store);
    expect(JSON.parse(readFileSync(f, 'utf8')).plugins[0].enabled).toBe(true);
  });

  it('切换启用状态', () => {
    const f = join(tmp(), 'store.json');
    saveStore(f, { version: 1, plugins: [{ id: 'a', enabled: false, installedAt: 'x', mainHash: 'h' }] });
    setEnabledEntry(f, 'a', true);
    expect(loadStore(f).plugins[0]?.enabled).toBe(true);
  });
});
