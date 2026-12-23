import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { PACK_ID_PATTERN, PackSpecError, issue, isObject, type ExtensionManifest } from '@xpet/pet-spec';
import { loadExtension, type LoadedExtension } from './extension.ts';
import type { LoadedPack } from './loader.ts';
import { resolveInside } from './paths.ts';

export interface ExtensionRoots {
  builtin?: string;
  user?: string;
}

export interface ExtensionStore {
  version: 1;
  enabled: string[];
}

export interface ExtensionListEntry {
  id: string;
  name: string;
  version: string;
  builtin: boolean;
  enabled: boolean;
}

const empty = (): ExtensionStore => ({ version: 1, enabled: [] });

export function loadExtensionStore(file: string): ExtensionStore {
  if (!existsSync(file)) return empty();
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!isObject(raw) || raw.version !== 1 || !Array.isArray(raw.enabled)) return empty();
    const enabled = raw.enabled.filter(
      (id): id is string => typeof id === 'string' && PACK_ID_PATTERN.test(id),
    );
    return { version: 1, enabled };
  } catch {
    return empty();
  }
}

export function saveExtensionStore(file: string, store: ExtensionStore): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  renameSync(tmp, file);
}

/** 启用状态与包状态、插件状态分离；未知/非法 id 静默丢弃。 */
export function setExtensionEnabled(file: string, id: string, enabled: boolean): ExtensionStore {
  const store = loadExtensionStore(file);
  const set = new Set(store.enabled);
  if (enabled) set.add(id);
  else set.delete(id);
  const next: ExtensionStore = { version: 1, enabled: [...set].sort() };
  saveExtensionStore(file, next);
  return next;
}

function isExtensionDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory() && existsSync(join(dir, 'extension.json'));
  } catch {
    return false;
  }
}

/** 找扩展根：用户目录优先于内置目录，同名时用户版覆盖。 */
export function findExtensionDir(
  roots: ExtensionRoots,
  id: string,
): { dir: string; builtin: boolean } | null {
  if (typeof id !== 'string' || !PACK_ID_PATTERN.test(id)) return null;
  for (const [root, builtin] of [[roots.user, false], [roots.builtin, true]] as const) {
    if (!root) continue;
    let dir: string;
    try {
      dir = resolveInside(root, id);
    } catch {
      continue;
    }
    if (isExtensionDir(dir)) return { dir, builtin };
  }
  return null;
}

function readEntry(dir: string, id: string, builtin: boolean, enabled: Set<string>): ExtensionListEntry | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8'));
    if (!isObject(raw) || raw.id !== id) return null;
    return {
      id,
      name: typeof raw.name === 'string' ? raw.name : id,
      version: typeof raw.version === 'string' ? raw.version : '-',
      builtin,
      enabled: enabled.has(id),
    };
  } catch {
    return null;
  }
}

export function listExtensions(roots: ExtensionRoots, store: ExtensionStore): ExtensionListEntry[] {
  const enabled = new Set(store.enabled);
  const seen = new Map<string, ExtensionListEntry>();
  for (const [root, builtin] of [[roots.user, false], [roots.builtin, true]] as const) {
    if (!root) continue;
    let names: string[] = [];
    try {
      names = readdirSync(root).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      if (seen.has(name) || !PACK_ID_PATTERN.test(name)) continue;
      const entry = readEntry(join(root, name), name, builtin, enabled);
      if (entry) seen.set(name, entry);
    }
  }
  return [...seen.values()];
}

/** 安装源目录内不允许符号链接，避免把包外文件带进 userData。 */
function assertPlainTree(dir: string): void {
  const st = lstatSync(dir);
  if (st.isSymbolicLink()) {
    throw new PackSpecError([issue(dir, 'E_SYMLINK', '扩展不允许符号链接')]);
  }
  if (st.isDirectory()) {
    for (const name of readdirSync(dir)) assertPlainTree(join(dir, name));
  }
}

/**
 * 从目录安装扩展：先用当前基础包做完整静态校验，再复制到用户根。
 * 纯数据，不执行任何代码。目录名不要求等于 extension.id。
 */
export function installExtension(sourceDir: string, destRoot: string, base: LoadedPack): ExtensionManifest {
  assertPlainTree(sourceDir);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolveInside(sourceDir, 'extension.json'), 'utf8'));
  } catch (error) {
    throw new PackSpecError([issue('extension.json', 'E_EXT_NOT_FOUND', `无法读取：${(error as Error).message}`)]);
  }
  const id = isObject(raw) && typeof raw.id === 'string' ? raw.id : '';
  if (!PACK_ID_PATTERN.test(id)) {
    throw new PackSpecError([issue('id', 'E_EXT_ID', 'extension.json 缺少合法 id')]);
  }
  const loaded = loadExtension(base, id, sourceDir);
  mkdirSync(destRoot, { recursive: true });
  const dest = resolveInside(destRoot, id);
  if (existsSync(dest)) {
    throw new PackSpecError([issue('extension', 'E_EXT_EXISTS', `扩展 ${id} 已安装`)]);
  }
  cpSync(sourceDir, dest, { recursive: true });
  return loaded.manifest;
}

export function uninstallExtension(destRoot: string, id: string): void {
  if (typeof id !== 'string' || !PACK_ID_PATTERN.test(id)) {
    throw new PackSpecError([issue('id', 'E_EXT_ID', '扩展 id 非法')]);
  }
  const dest = resolveInside(destRoot, id);
  if (!isExtensionDir(dest)) {
    throw new PackSpecError([issue('extension', 'E_EXT_NOT_FOUND', `扩展 ${id} 未安装`)]);
  }
  rmSync(dest, { recursive: true, force: true });
}

/** 加载全部已启用扩展；单个坏包被隔离，不阻断其他扩展。 */
export function loadEnabledExtensions(
  base: LoadedPack,
  roots: ExtensionRoots,
  store: ExtensionStore,
): { loaded: LoadedExtension[]; errors: Array<{ id: string; message: string }> } {
  const loaded: LoadedExtension[] = [];
  const errors: Array<{ id: string; message: string }> = [];
  for (const id of store.enabled) {
    const found = findExtensionDir(roots, id);
    if (!found) {
      errors.push({ id, message: '扩展不存在或已卸载' });
      continue;
    }
    try {
      loaded.push(loadExtension(base, id, found.dir));
    } catch (error) {
      errors.push({ id, message: (error as Error).message });
    }
  }
  return { loaded, errors };
}
