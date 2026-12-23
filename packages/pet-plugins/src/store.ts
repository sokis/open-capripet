import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface StoreEntry {
  id: string;
  enabled: boolean;
  installedAt: string;
  mainHash: string;
}

export interface PluginStore {
  version: 1;
  plugins: StoreEntry[];
}

const empty = (): PluginStore => ({ version: 1, plugins: [] });

export function loadStore(file: string): PluginStore {
  if (!existsSync(file)) return empty();
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw || raw.version !== 1 || !Array.isArray(raw.plugins)) return empty();
    const plugins = raw.plugins.filter(
      (p: unknown): p is StoreEntry =>
        !!p && typeof p === 'object' &&
        typeof (p as StoreEntry).id === 'string' &&
        typeof (p as StoreEntry).enabled === 'boolean' &&
        typeof (p as StoreEntry).installedAt === 'string' &&
        typeof (p as StoreEntry).mainHash === 'string',
    );
    return { version: 1, plugins };
  } catch {
    return empty();
  }
}

export function saveStore(file: string, store: PluginStore): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  renameSync(tmp, file);
}

export function upsertEntry(store: PluginStore, entry: StoreEntry): PluginStore {
  const rest = store.plugins.filter((p) => p.id !== entry.id);
  return {
    version: 1,
    plugins: [...rest, entry].sort((a, b) => a.installedAt.localeCompare(b.installedAt)),
  };
}

export function setEnabledEntry(file: string, id: string, enabled: boolean): PluginStore {
  const store = loadStore(file);
  const next = {
    ...store,
    plugins: store.plugins.map((p) => (p.id === id ? { ...p, enabled } : p)),
  };
  saveStore(file, next);
  return next;
}
