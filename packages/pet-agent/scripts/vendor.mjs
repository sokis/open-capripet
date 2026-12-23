// 把 dist/pi-agent.mjs 原子写进运行时生成物目录，并落 sha256（与 pet-kernel 同格式）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO, RUNTIME_VENDOR_DIR } from '../../../tools/build/runtime-vendor-paths.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../dist/pi-agent.mjs');
const dst = resolve(RUNTIME_VENDOR_DIR, 'pi-agent.mjs');

function fail(reason) {
  console.error(`[agent:vendor] FAIL ${reason}`);
  process.exit(1);
}

try {
  if (!existsSync(src)) fail('缺少 dist/pi-agent.mjs，请先运行 rollup -c');
  const buf = readFileSync(src);
  const digest = createHash('sha256').update(buf).digest('hex');
  mkdirSync(dirname(dst), { recursive: true });
  const tmp = `${dst}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, dst);
  writeFileSync(`${dst}.sha256`, `${digest}\n`, 'utf8');
  if (createHash('sha256').update(readFileSync(dst)).digest('hex') !== digest) {
    fail('回读校验不一致');
  }
  console.log(`[agent:vendor] ${relative(REPO, dst)} sha256=${digest.slice(0, 12)}`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
