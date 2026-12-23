import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, normalize, resolve, sep } from 'node:path';
import { PackSpecError, issue } from '@xpet/pet-spec';

const fail = (path: string, code: string, message: string): never => {
  throw new PackSpecError([issue(path, code, message)]);
};

export function resolveInside(root: string, rel: string): string {
  if (typeof rel !== 'string' || rel.length === 0) {
    throw new PackSpecError([issue('path', 'E_PATH', '路径必须是非空字符串')]);
  }
  if (isAbsolute(rel)) {
    throw new PackSpecError([issue(rel, 'E_PATH', '不允许绝对路径')]);
  }
  const normalized = normalize(rel);
  if (normalized === '..' || normalized.startsWith(`..${sep}`)) {
    throw new PackSpecError([issue(rel, 'E_PATH', '不允许目录穿越')]);
  }
  const rootAbs = realpathSync(root);
  const abs = resolve(rootAbs, normalized);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) {
    throw new PackSpecError([issue(rel, 'E_PATH', '路径越出包根')]);
  }
  try {
    if (lstatSync(abs).isSymbolicLink()) {
      fail(rel, 'E_SYMLINK', '目标不允许符号链接');
    }
  } catch (error) {
    if (error instanceof PackSpecError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      fail(rel, 'E_PATH', '无法读取目标路径');
    }
  }

  // 路径链复核：从目标向上找最近的已存在祖先，要求它等于自身 realpath（链上无符号链接）
  // 且仍在包根内。rootAbs 本身已经是 realpath。
  let probe = abs;
  for (;;) {
    try {
      const real = realpathSync(probe);
      if (real !== probe) {
        fail(rel, 'E_SYMLINK', '路径包含符号链接');
      }
      if (real !== rootAbs && !real.startsWith(rootAbs + sep)) {
        fail(rel, 'E_PATH', '路径越出包根');
      }
      break;
    } catch (error) {
      if (error instanceof PackSpecError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        fail(rel, 'E_PATH', '无法读取目标路径');
      }
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }
  return abs;
}
