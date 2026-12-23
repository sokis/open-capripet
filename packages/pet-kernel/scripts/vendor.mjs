import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO, RUNTIME_RENDERER_VENDOR_DIR, RUNTIME_VENDOR_DIR } from '../../../tools/build/runtime-vendor-paths.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const targets = [
  ['dist/pet-kernel.cjs', resolve(RUNTIME_VENDOR_DIR, 'pet-kernel.cjs')],
  ['dist/pet-kernel.renderer.js', resolve(RUNTIME_RENDERER_VENDOR_DIR, 'pet-kernel.js')],
];

function fail(reason) {
  console.error(`[kernel:vendor] FAIL ${reason}`);
  process.exit(1);
}

try {
  for (const [srcRel, dst] of targets) {
    const src = resolve(here, '..', srcRel);
    if (!existsSync(src)) fail(`缺少 ${srcRel}，请先运行 pnpm kernel:build`);
    mkdirSync(dirname(dst), { recursive: true });
    const buf = readFileSync(src);
    const digest = sha256(buf);
    const tmp = `${dst}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, dst);
    writeFileSync(`${dst}.sha256`, `${digest}\n`, 'utf8');
    if (sha256(readFileSync(dst)) !== digest) fail(`回读校验不一致：${relative(REPO, dst)}`);
    console.log(`[kernel:vendor] ${relative(REPO, dst)} sha256=${digest.slice(0, 12)}`);
  }
} catch (error) {
  rmSync(resolve(RUNTIME_VENDOR_DIR, 'pet-kernel.cjs.tmp'), { force: true });
  rmSync(resolve(RUNTIME_RENDERER_VENDOR_DIR, 'pet-kernel.js.tmp'), { force: true });
  fail(error instanceof Error ? error.message : String(error));
}
