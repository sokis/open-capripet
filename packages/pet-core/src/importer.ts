import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  type Stats,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  PACK_ID_PATTERN,
  PackSpecError,
  RESERVED_PACK_IDS,
  issue,
} from '@xpet/pet-spec';
import { loadPack, type LoadedPack } from './loader.ts';
import { resolveInside } from './paths.ts';

export interface ImportOptions {
  sourceDir: string;
  destRoot: string;
  reservedIds?: readonly string[];
  requireSprites?: boolean;
}

function asPackError(error: unknown, path: string): PackSpecError {
  if (error instanceof PackSpecError) return error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (code === 'EEXIST' || code === 'ENOTEMPTY') {
    return new PackSpecError([issue(path, 'E_EXISTS', `目标已存在：${message}`)]);
  }
  return new PackSpecError([issue(path, 'E_IO', `文件操作失败：${message}`)]);
}

function statOrUndefined(path: string): Stats | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch (error) {
    throw asPackError(error, path);
  }
}

export function importPack(opts: ImportOptions): LoadedPack {
  const reserved = new Set<string>(opts.reservedIds ?? RESERVED_PACK_IDS);
  const requireSprites = opts.requireSprites ?? true;
  const loaded = loadPack(opts.sourceDir, { requireSprites });
  const id = loaded.manifest.id;

  if (reserved.has(id)) {
    throw new PackSpecError([issue('id', 'E_RESERVED', `内置包 id ${id} 不允许导入覆盖`)]);
  }

  const rootStat = statOrUndefined(opts.destRoot);
  if (rootStat && !rootStat.isDirectory()) {
    throw new PackSpecError([issue(opts.destRoot, 'E_IO', '安装根路径不是目录')]);
  }
  try {
    mkdirSync(opts.destRoot, { recursive: true });
  } catch (error) {
    throw asPackError(error, opts.destRoot);
  }

  const dest = resolveInside(opts.destRoot, id);
  if (existsSync(dest)) {
    throw new PackSpecError([issue('id', 'E_EXISTS', `包 ${id} 已安装`)]);
  }

  // 与 dest 同目录（已 realpath），先写临时目录，校验完整后 rename，保证安装原子性。
  const tmp = join(dirname(dest), `.tmp-${id}-${process.pid}-${Date.now()}`);
  try {
    mkdirSync(tmp);
    for (const file of loaded.files) {
      const src = resolveInside(loaded.root, file.rel);
      const out = resolveInside(tmp, file.rel);
      mkdirSync(dirname(out), { recursive: true });
      copyFileSync(src, out);
    }
    const staged = loadPack(tmp, { requireSprites });
    if (staged.digest !== loaded.digest) {
      throw new PackSpecError([issue('', 'E_DIGEST', '复制后内容与源不一致')]);
    }
    renameSync(tmp, dest);
    return { ...staged, root: dest };
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw asPackError(error, dest);
  }
}

export function uninstallPack(opts: {
  id: string;
  destRoot: string;
  reservedIds?: readonly string[];
}): void {
  if (typeof opts.id !== 'string' || !PACK_ID_PATTERN.test(opts.id)) {
    throw new PackSpecError([issue('id', 'E_ID', 'id 必须是合法包 id')]);
  }
  const reserved = new Set<string>(opts.reservedIds ?? RESERVED_PACK_IDS);
  if (reserved.has(opts.id)) {
    throw new PackSpecError([issue('id', 'E_RESERVED', `内置包 ${opts.id} 不允许卸载`)]);
  }
  const rootStat = statOrUndefined(opts.destRoot);
  if (!rootStat) {
    throw new PackSpecError([issue('id', 'E_NOT_FOUND', `包 ${opts.id} 未安装`)]);
  }
  if (!rootStat.isDirectory()) {
    throw new PackSpecError([issue(opts.destRoot, 'E_IO', '安装根路径不是目录')]);
  }
  const dir = resolveInside(opts.destRoot, opts.id);
  if (!existsSync(dir)) {
    throw new PackSpecError([issue('id', 'E_NOT_FOUND', `包 ${opts.id} 未安装`)]);
  }
  rmSync(dir, { recursive: true, force: true });
}
