// runtime-vendor-paths.mjs — 运行时生成物的唯一落盘位置。
// 源码树 apps/desktop/runtime/src 只放手写代码；TS 包与 npm three 的构建产物
// 统一写到 apps/desktop/runtime/dist/vendor（gitignore），打包时再复制进交付包。
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const REPO = fileURLToPath(new URL('../../', import.meta.url));
export const RUNTIME_ROOT = join(REPO, 'apps', 'desktop', 'runtime');
export const RUNTIME_DIST_DIR = join(RUNTIME_ROOT, 'dist');
export const RUNTIME_VENDOR_DIR = join(RUNTIME_DIST_DIR, 'vendor');
export const RUNTIME_RENDERER_VENDOR_DIR = join(RUNTIME_VENDOR_DIR, 'renderer');
