#!/usr/bin/env node
// ensure-runtime-vendor.mjs — 测试/类型检查前的生成物就绪检查。
// 源码树不再提交 vendor；如果 dist/vendor 缺失、哈希不符或比真源旧，就自动跑一次
// pnpm core:vendor。生成物最新时只做 stat/哈希检查，直接退出。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO, RUNTIME_ROOT, RUNTIME_VENDOR_DIR } from './runtime-vendor-paths.mjs';

const MANIFEST = fileURLToPath(new URL('./runtime-vendor-manifest.json', import.meta.url));
const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const declaredRoot = String(manifest.root || '').replaceAll('\\', '/');
const actualRoot = relative(REPO, RUNTIME_VENDOR_DIR).replaceAll('\\', '/');
if (declaredRoot !== actualRoot || !Array.isArray(manifest.artifacts) || !manifest.artifacts.length) {
  console.error(`[vendor] 清单 root/artifacts 非法：root=${declaredRoot}，应为 ${actualRoot}`);
  process.exit(1);
}
const artifacts = manifest.artifacts.map((a) => ({
  ...a,
  path: join(RUNTIME_VENDOR_DIR, a.file),
  shaPath: join(dirname(join(RUNTIME_VENDOR_DIR, a.file)), a.sha),
}));

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
// 只看构建输入：跳过依赖/产物/测试夹具缓存，避免 sprites:check、fixture 生成等
// 顺手改到无关文件就让生成物“变旧”。
const SKIP_DIRS = new Set([
  'node_modules', 'dist', '.git', '__pycache__', '.pytest_cache', 'fixtures', 'tests', 'test',
]);

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (
      entry.isFile()
      && /\.(?:[cm]?[jt]sx?|json)$/.test(entry.name)
      && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)
    ) out.push(full);
  }
  return out;
}

// 只看可能改变生成物的输入：workspace 包源码/构建脚本、vendor 工具、lockfile、
// runtime 的 three 依赖。不扫 packages/*/dist（它是中间产物，会让「永远过期」）。
function newestSourceMtime() {
  let newest = 0;
  const files = [];
  for (const name of readdirSync(join(REPO, 'packages'))) {
    const pkg = join(REPO, 'packages', name);
    if (!statSync(pkg).isDirectory()) continue;
    files.push(...walk(pkg));
  }
  for (const f of [
    'tools/build/vendor.mjs',
    'tools/build/three-vendor.mjs',
    'tools/build/runtime-vendor-paths.mjs',
    'tools/build/runtime-vendor-manifest.json',
    'pnpm-lock.yaml',
    'apps/desktop/runtime/package.json',
  ]) {
    const p = join(REPO, f);
    if (existsSync(p)) files.push(p);
  }
  const threePkg = join(RUNTIME_ROOT, 'node_modules', 'three', 'package.json');
  const threeMin = join(RUNTIME_ROOT, 'node_modules', 'three', 'build', 'three.min.js');
  if (existsSync(threePkg)) files.push(threePkg);
  if (existsSync(threeMin)) files.push(threeMin);
  for (const f of files) {
    try {
      const m = statSync(f).mtimeMs;
      if (m > newest) newest = m;
    } catch { /* 并发清理时忽略 */ }
  }
  return newest;
}

function verify() {
  const problems = [];
  let oldestOutput = Infinity;
  for (const a of artifacts) {
    if (!existsSync(a.path)) {
      problems.push(`缺少 ${relative(REPO, a.path)}`);
      continue;
    }
    if (!existsSync(a.shaPath)) {
      problems.push(`缺少 ${relative(REPO, a.shaPath)}`);
      continue;
    }
    const actual = sha256(a.path);
    const expected = readFileSync(a.shaPath, 'utf8').trim();
    if (actual !== expected) problems.push(`哈希不一致：${relative(REPO, a.path)}`);
    oldestOutput = Math.min(oldestOutput, statSync(a.path).mtimeMs, statSync(a.shaPath).mtimeMs);
  }
  if (!problems.length && newestSourceMtime() > oldestOutput) problems.push('生成物比真源旧');
  return problems;
}

function build() {
  console.log('[vendor] 生成物缺失或过期，先运行 pnpm core:vendor …');
  // 经 pnpm 脚本调用时 npm_execpath 可能指向 JS（pnpm.cjs，用当前 node 拉起）
  // 或 standalone 可执行文件（直接 spawn）；都没有才退回 PATH 里的 pnpm。
  const execPath = process.env.npm_execpath;
  let result;
  if (execPath && existsSync(execPath) && /\.(?:c|m)?js$/i.test(execPath)) {
    result = spawnSync(process.execPath, [execPath, 'core:vendor'], {
      cwd: REPO, stdio: 'inherit',
    });
  } else if (execPath && existsSync(execPath)) {
    result = spawnSync(execPath, ['core:vendor'], {
      cwd: REPO,
      stdio: 'inherit',
      shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(execPath),
    });
  } else {
    result = spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['core:vendor'], {
      cwd: REPO, stdio: 'inherit', shell: process.platform === 'win32',
    });
  }
  if (result.error) {
    console.error(`[vendor] 无法启动 pnpm：${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[vendor] pnpm core:vendor 失败（exit ${result.status}）`);
    process.exit(result.status || 1);
  }
}

let problems = verify();
if (problems.length) {
  build();
  problems = verify();
}
if (problems.length) {
  console.error('[vendor] 生成物校验失败：');
  for (const p of problems) console.error(`  - ${p}`);
  console.error('  修复：pnpm core:vendor');
  process.exit(1);
}
console.log(`[vendor] ready（${artifacts.length} 个生成物，位置 apps/desktop/runtime/dist/vendor）`);
