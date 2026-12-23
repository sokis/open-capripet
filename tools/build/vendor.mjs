#!/usr/bin/env node
// 统一的 TS 包 → 运行时生成物复制器（八个新抽出的领域包共用）。
// 用法：node tools/build/vendor.mjs <包目录名>（通常由 packages/<name>/package.json 的 vendor 脚本调用）。
// 只做「检查 dist → 原子复制 → 写 sha256 → 回读校验」，不负责构建。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, relative } from 'node:path';
import { REPO, RUNTIME_RENDERER_VENDOR_DIR, RUNTIME_VENDOR_DIR } from './runtime-vendor-paths.mjs';

const OUTPUTS = {
  'pet-telemetry': join(RUNTIME_VENDOR_DIR, 'pet-telemetry.cjs'),
  'pet-model-scheduler': join(RUNTIME_VENDOR_DIR, 'pet-model-scheduler.cjs'),
  'pet-arbiter': join(RUNTIME_RENDERER_VENDOR_DIR, 'pet-arbiter.js'),
  'pet-intent-model': join(RUNTIME_RENDERER_VENDOR_DIR, 'pet-intent-model.js'),
  'pet-action-catalog': join(RUNTIME_RENDERER_VENDOR_DIR, 'pet-action-catalog.js'),
  'pet-roam': join(RUNTIME_RENDERER_VENDOR_DIR, 'pet-roam.js'),
  'pet-timing': join(RUNTIME_RENDERER_VENDOR_DIR, 'pet-timing.js'),
  'pet-policy': join(RUNTIME_RENDERER_VENDOR_DIR, 'pet-policy.js'),
  'pet-render-util': join(RUNTIME_RENDERER_VENDOR_DIR, 'pet-render-util.js'),
};
const BUILD_HINTS = {
  'pet-telemetry': 'pnpm telemetry:build',
  'pet-model-scheduler': 'pnpm model-scheduler:build',
  'pet-arbiter': 'pnpm arbiter:build',
  'pet-intent-model': 'pnpm intent-model:build',
  'pet-action-catalog': 'pnpm action-catalog:build',
  'pet-roam': 'pnpm roam:build',
  'pet-timing': 'pnpm timing:build',
  'pet-policy': 'pnpm policy:build',
  'pet-render-util': 'pnpm render-util:build',
};

const name = process.argv[2];
const out = name && OUTPUTS[name];
if (!out) {
  console.error(`[vendor] 用法：node tools/build/vendor.mjs <${Object.keys(OUTPUTS).join('|')}>`);
  process.exit(1);
}

const dist = join(REPO, 'packages', name, 'dist', basename(out));
const shaPath = `${out}.sha256`;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const fail = (reason) => {
  console.error(`[vendor:${name}] FAIL ${reason}`);
  process.exit(1);
};

if (!existsSync(dist)) {
  fail(`缺少 ${dist}，请先运行 ${BUILD_HINTS[name]}`);
}

const tmpOut = `${out}.tmp`;
const tmpSha = `${shaPath}.tmp`;
try {
  const buf = readFileSync(dist);
  const expected = sha256(buf);
  mkdirSync(join(out, '..'), { recursive: true });
  // 先写临时文件再 rename，避免中途失败留下半截产物或与产物不匹配的 sha。
  writeFileSync(tmpOut, buf);
  writeFileSync(tmpSha, `${expected}\n`, 'utf8');
  renameSync(tmpOut, out);
  renameSync(tmpSha, shaPath);

  const actual = sha256(readFileSync(out));
  const recorded = readFileSync(shaPath, 'utf8').trim();
  if (actual !== expected || recorded !== expected) {
    fail(`回读校验不一致：actual=${actual.slice(0, 12)} recorded=${recorded.slice(0, 12)} expected=${expected.slice(0, 12)}`);
  }
  console.log(`[vendor:${name}] ${relative(REPO, out)} sha256=${expected.slice(0, 12)}`);
} catch (err) {
  rmSync(tmpOut, { force: true });
  rmSync(tmpSha, { force: true });
  fail(err instanceof Error ? err.message : String(err));
}
