import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import {
  isSafeRelativePath,
  validateManifest,
  type PluginManifest,
} from '@xpet/pet-plugin-sdk';
import { PluginInstallError } from './errors.ts';

const MAX_CODE = 256 * 1024;
const MAX_PACKAGE = 2 * 1024 * 1024;
const MAX_FILES = 200;
const ALLOWED = new Set(['.json', '.js', '.md', '.txt', '.png']);

export interface InspectedPackage {
  manifest: PluginManifest;
  root: string;
  files: string[];
  mainHash: string;
  totalBytes: number;
}

/** 清单校验来源：只有内置插件可以声明内置专用权限；缺省按第三方处理。 */
export type PluginSource = 'builtin' | 'thirdparty';

export interface InspectOptions {
  source?: PluginSource;
}

function fail(code: string, message: string): never {
  throw new PluginInstallError(code, message);
}

function walk(root: string, dir: string, out: string[], state: { bytes: number }): void {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) fail('E_PLUGIN_PATH', `不允许符号链接：${relative(root, abs)}`);
    if (st.isDirectory()) {
      walk(root, abs, out, state);
      continue;
    }
    if (!st.isFile()) fail('E_PLUGIN_PATH', `不允许的特殊文件：${relative(root, abs)}`);
    const rel = relative(root, abs).split(sep).join('/');
    if (!isSafeRelativePath(rel)) fail('E_PLUGIN_PATH', `非法路径：${rel}`);
    const ext = rel.slice(rel.lastIndexOf('.')).toLowerCase();
    if (!ALLOWED.has(ext)) fail('E_PLUGIN_PATH', `不允许的文件类型：${rel}`);
    state.bytes += st.size;
    if (st.size > MAX_PACKAGE) fail('E_PLUGIN_SIZE', `单文件超限：${rel}`);
    out.push(rel);
    if (out.length > MAX_FILES) fail('E_PLUGIN_SIZE', `文件数超过 ${MAX_FILES}`);
  }
}

export function inspectDirectory(rootInput: string, opts: InspectOptions = {}): InspectedPackage {
  const root = resolve(rootInput);
  let rootStat;
  try {
    rootStat = statSync(root);
  } catch {
    fail('E_PLUGIN_NOT_FOUND', `插件目录不存在：${rootInput}`);
  }
  if (!rootStat.isDirectory()) fail('E_PLUGIN_PATH', '插件源必须是目录');

  const files: string[] = [];
  const state = { bytes: 0 };
  walk(root, root, files, state);
  if (state.bytes > MAX_PACKAGE) fail('E_PLUGIN_SIZE', `插件包超过 ${MAX_PACKAGE} 字节`);

  let raw: unknown;
  try {
    const pluginPath = join(root, 'plugin.json');
    raw = JSON.parse(readFileSync(pluginPath, 'utf8'));
  } catch {
    fail('E_PLUGIN_JSON', 'plugin.json 缺失或无法解析');
  }
  // 默认 thirdparty：调用方（安装/打包/作者自检）都按第三方处理；
  // 只有宿主加载内置插件时显式传 source:'builtin'，才允许内置专用权限。
  const result = validateManifest(raw, {
    path: join(root, 'plugin.json'),
    source: opts.source ?? 'thirdparty',
  });
  if (!result.ok) {
    const first = result.issues[0];
    if (!first) fail('E_PLUGIN_JSON', '清单校验失败');
    fail(first.code, `${first.field ? first.field + '：' : ''}${first.message}`);
  }
  const manifest = result.value;
  const mainPath = resolve(root, manifest.main);
  if (mainPath !== join(root, manifest.main)) fail('E_PLUGIN_PATH', 'main 越出插件目录');
  let codeBytes: Buffer;
  try {
    codeBytes = readFileSync(mainPath);
  } catch {
    fail('E_PLUGIN_MAIN', `主文件不存在：${manifest.main}`);
  }
  if (codeBytes.length > MAX_CODE) fail('E_PLUGIN_SIZE', `主文件超过 ${MAX_CODE} 字节`);
  const mainHash = createHash('sha256').update(codeBytes).digest('hex');
  return { manifest, root, files, mainHash, totalBytes: state.bytes };
}
