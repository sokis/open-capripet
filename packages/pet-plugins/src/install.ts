import {
  cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { unzipSync } from 'fflate';
import {
  validateManifest,
  type PluginPanelContribution,
  type PluginContributions,
  type PluginSettingField,
  type PluginTier,
} from '@xpet/pet-plugin-sdk';
import { inspectDirectory, type InspectedPackage } from './inspect.ts';
import { PluginInstallError } from './errors.ts';
import { loadStore, saveStore, upsertEntry, type StoreEntry } from './store.ts';

const MAX_INSTALLED = 32;
const MAX_PACKAGE = 2 * 1024 * 1024;

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  permissions: string[];
  capabilities: string[];
  description?: string;
  settings?: PluginSettingField[];
  panel?: PluginPanelContribution[];
  contributions?: PluginContributions;
  tier?: PluginTier;
  defaultEnabled?: boolean;
  enabled: boolean;
  installedAt: string;
  mainHash: string;
  dir: string;
}

const fail = (code: string, message: string): never => {
  throw new PluginInstallError(code, message);
};

function extractZip(file: string, dest: string): void {
  const data = new Uint8Array(readFileSync(file));
  let total = 0;
  const violations: string[] = [];
  const files = unzipSync(data, {
    filter: (info) => {
      const name = info.name.replace(/\\/g, '/');
      if (name.startsWith('/') || name.split('/').some((p) => p === '..' || p === '')) {
        violations.push(`非法路径：${info.name}`);
        return false;
      }
      if (info.originalSize > MAX_PACKAGE) {
        violations.push(`单文件超限：${info.name}`);
        return false;
      }
      total += info.originalSize;
      if (total > MAX_PACKAGE) {
        violations.push('解压后超过 2MB');
        return false;
      }
      return true;
    },
  });
  if (violations.length) fail('E_PLUGIN_SIZE', violations[0] ?? '解压失败');
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith('/')) continue;
    const abs = join(dest, name);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, bytes);
  }
}

function readManifest(dir: string): {
  name: string;
  version: string;
  permissions: string[];
  capabilities: string[];
  description?: string;
  settings: PluginSettingField[];
  panel?: PluginPanelContribution[];
  contributions?: PluginContributions;
  tier?: PluginTier;
  defaultEnabled?: boolean;
} {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
    const permissions = Array.isArray(raw.permissions)
      ? raw.permissions.filter((p: unknown): p is string => typeof p === 'string')
      : [];
    const capabilities = Array.isArray(raw.capabilities)
      ? raw.capabilities.filter((p: unknown): p is string => typeof p === 'string')
      : [];
    const description = typeof raw.description === 'string' ? raw.description : undefined;
    const settings: PluginSettingField[] = Array.isArray(raw.settings)
      ? raw.settings.filter((s: unknown) =>
          !!s && typeof s === 'object' && typeof (s as { key?: unknown }).key === 'string')
      : [];
    const checked = validateManifest(raw);
    const panel = checked.ok ? checked.value.panel : undefined;
    const contributions = checked.ok ? checked.value.contributions : undefined;
    const tier = checked.ok ? checked.value.tier : undefined;
    const defaultEnabled = checked.ok ? checked.value.defaultEnabled : undefined;
    return {
      name: String(raw.name || '未知插件'),
      version: String(raw.version || '0.0.0'),
      permissions,
      capabilities,
      description,
      settings,
      ...(panel !== undefined ? { panel } : {}),
      ...(contributions !== undefined ? { contributions } : {}),
      ...(tier !== undefined ? { tier } : {}),
      ...(defaultEnabled !== undefined ? { defaultEnabled } : {}),
    };
  } catch {
    return { name: '未知插件', version: '0.0.0', permissions: [], capabilities: [], settings: [] };
  }
}

export function installPlugin(source: string, opts: { root: string }): InstalledPlugin {
  const root = opts.root;
  mkdirSync(root, { recursive: true });
  const storeFile = join(root, 'store.json');
  const store = loadStore(storeFile);
  if (store.plugins.length >= MAX_INSTALLED) fail('E_PLUGIN_LIMIT', `最多安装 ${MAX_INSTALLED} 个插件`);

  const staging = join(root, `.staging-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(staging, { recursive: true });
  try {
    const isDirectory = statSync(source).isDirectory();
    if (isDirectory) {
      inspectDirectory(source);
      cpSync(source, staging, { recursive: true });
    } else {
      if (!source.endsWith('.petplugin')) fail('E_PLUGIN_PATH', '插件包必须是 .petplugin 或目录');
      extractZip(source, staging);
    }
    const inspected: InspectedPackage = inspectDirectory(staging);
    const id = inspected.manifest.id;
    const dest = join(root, id);
    if (existsSync(dest) || store.plugins.some((p) => p.id === id)) {
      fail('E_PLUGIN_EXISTS', `插件已安装：${id}`);
    }
    renameSync(staging, dest);
    const entry: StoreEntry = {
      id,
      enabled: false,
      installedAt: new Date().toISOString(),
      mainHash: inspected.mainHash,
    };
    saveStore(storeFile, upsertEntry(store, entry));
    const meta = readManifest(dest);
    return {
      id,
      ...meta,
      enabled: false,
      installedAt: entry.installedAt,
      mainHash: entry.mainHash,
      dir: dest,
    };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

export function uninstallPlugin(id: string, opts: { root: string }): void {
  const root = opts.root;
  const storeFile = join(root, 'store.json');
  const store = loadStore(storeFile);
  if (!store.plugins.some((p) => p.id === id)) fail('E_PLUGIN_NOT_FOUND', `插件未安装：${id}`);
  rmSync(join(root, id), { recursive: true, force: true });
  saveStore(storeFile, { ...store, plugins: store.plugins.filter((p) => p.id !== id) });
  try {
    unlinkSync(join(root, '..', 'plugin-data', `${id}.json`));
  } catch {
    /* 没有数据就跳过 */
  }
}

export function listInstalled(opts: { root: string }): InstalledPlugin[] {
  const store = loadStore(join(opts.root, 'store.json'));
  return store.plugins.map((p) => {
    const dir = join(opts.root, p.id);
    return {
      id: p.id,
      ...readManifest(dir),
      enabled: p.enabled,
      installedAt: p.installedAt,
      mainHash: p.mainHash,
      dir,
    };
  });
}

export function readPluginMain(id: string, opts: { root: string }): string {
  const dir = join(opts.root, id);
  const raw = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
  const main = typeof raw.main === 'string' ? raw.main : 'main.js';
  return readFileSync(join(dir, main), 'utf8');
}
