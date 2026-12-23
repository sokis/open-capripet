import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO, RUNTIME_VENDOR_DIR } from '../../../tools/build/runtime-vendor-paths.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../dist/pet-plugins.cjs');
const dst = resolve(RUNTIME_VENDOR_DIR, 'pet-plugins.cjs');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const fail = (message) => {
  console.error(`[plugins:vendor] FAIL ${message}`);
  process.exit(1);
};

if (!existsSync(src)) fail('缺少 dist/pet-plugins.cjs，请先运行 pnpm plugins:build');
try {
  const buf = readFileSync(src);
  const digest = sha256(buf);
  mkdirSync(dirname(dst), { recursive: true });
  const tmp = `${dst}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, dst);
  writeFileSync(`${dst}.sha256`, `${digest}\n`, 'utf8');
  if (sha256(readFileSync(dst)) !== digest) fail('回读校验不一致');
  console.log(`[plugins:vendor] ${relative(REPO, dst)} sha256=${digest.slice(0, 12)}`);
} catch (error) {
  rmSync(`${dst}.tmp`, { force: true });
  fail(error instanceof Error ? error.message : String(error));
}
