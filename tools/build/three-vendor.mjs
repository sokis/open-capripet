#!/usr/bin/env node
// three-vendor.mjs — 把 runtime 依赖的 npm three 复制到生成物目录。
// 以前 three.min.js 以「第三方 vendor」名义入库；现在与其它构建产物一样只在
// apps/desktop/runtime/dist/vendor/renderer 下生成，源码树里不再保留副本。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { RUNTIME_RENDERER_VENDOR_DIR, RUNTIME_ROOT, REPO } from './runtime-vendor-paths.mjs';

const THREE_DIR = join(RUNTIME_ROOT, 'node_modules', 'three');
const src = join(THREE_DIR, 'build', 'three.min.js');
const outDir = RUNTIME_RENDERER_VENDOR_DIR;
const out = join(outDir, 'three.min.js');
const shaPath = `${out}.sha256`;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function fail(reason) {
  console.error(`[three:vendor] FAIL ${reason}`);
  process.exit(1);
}

if (!existsSync(src)) {
  fail(`缺少 ${relative(REPO, src)}；请先运行 pnpm install（three 是 runtime 的依赖）`);
}

try {
  const pkgPath = join(THREE_DIR, 'package.json');
  let version = 'unknown';
  try {
    version = JSON.parse(readFileSync(pkgPath, 'utf8')).version || version;
  } catch {
    fail(`无法读取 ${relative(REPO, pkgPath)}`);
  }
  const buf = readFileSync(src);
  if (buf.length < 100_000) fail(`three.min.js 体积异常（${buf.length} 字节）`);
  const expected = sha256(buf);
  mkdirSync(outDir, { recursive: true });
  const tmpOut = `${out}.tmp`;
  const tmpSha = `${shaPath}.tmp`;
  writeFileSync(tmpOut, buf);
  writeFileSync(tmpSha, `${expected}\n`, 'utf8');
  renameSync(tmpOut, out);
  renameSync(tmpSha, shaPath);
  if (sha256(readFileSync(out)) !== expected || readFileSync(shaPath, 'utf8').trim() !== expected) {
    fail('回读校验不一致');
  }
  console.log(`[three:vendor] ${relative(REPO, out)} sha256=${expected.slice(0, 12)} (three@${version})`);
} catch (err) {
  rmSync(`${out}.tmp`, { force: true });
  rmSync(`${shaPath}.tmp`, { force: true });
  fail(err instanceof Error ? err.message : String(err));
}
