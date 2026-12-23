import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME_VENDOR_DIR } from '../../../tools/build/runtime-vendor-paths.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../dist/pet-core.cjs');
const outDir = RUNTIME_VENDOR_DIR;
const out = resolve(outDir, 'pet-core.cjs');
const shaPath = resolve(outDir, 'pet-core.sha256');
const tmpCjs = `${out}.tmp`;
const tmpSha = `${shaPath}.tmp`;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function fail(reason) {
  console.error(`[vendor] FAIL ${reason}`);
  process.exit(1);
}

if (!existsSync(dist)) {
  fail('缺少 dist/pet-core.cjs，请先运行 pnpm core:build');
}

try {
  const buf = readFileSync(dist);
  const expected = sha256(buf);
  mkdirSync(outDir, { recursive: true });
  // 先写临时文件再 rename，避免中途失败留下半截 cjs 或与新 cjs 不匹配的 sha。
  writeFileSync(tmpCjs, buf);
  writeFileSync(tmpSha, `${expected}\n`, 'utf8');
  renameSync(tmpCjs, out);
  renameSync(tmpSha, shaPath);

  const actual = sha256(readFileSync(out));
  const recorded = readFileSync(shaPath, 'utf8').trim();
  if (actual !== expected || recorded !== expected) {
    fail(`回读校验不一致：actual=${actual.slice(0, 12)} recorded=${recorded.slice(0, 12)} expected=${expected.slice(0, 12)}`);
  }
  console.log(`[vendor] ${out} sha256=${expected.slice(0, 12)}`);
} catch (err) {
  rmSync(tmpCjs, { force: true });
  rmSync(tmpSha, { force: true });
  fail(err instanceof Error ? err.message : String(err));
}
