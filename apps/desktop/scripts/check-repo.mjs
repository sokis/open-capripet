#!/usr/bin/env node
// check-repo.mjs — 目录结构守门：把 docs/architecture/repo-layout.md 的约定变成可执行规则。
// 只查「放错地方 / 放错层」的结构问题，不做代码风格检查。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const res = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'buffer' });
if (res.status !== 0) {
  console.error('[repo] 无法读取 git ls-files（需在仓库内运行）');
  process.exit(1);
}
const files = res.stdout.toString('utf8').split('\0').filter(Boolean);
const problems = [];
const abs = (f) => join(ROOT, f);

// 1) 禁止入库：过程产物 / 已迁出的构建输入 / 视频
const forbidden = [
  [/^work\//, '过程产物应放 work/（已 gitignore），不入库'],
  [/^apps\/desktop\/runtime\/tools\//, '工具应在根 tools/，runtime 只留运行时'],
  [/^apps\/desktop\/runtime\/src\/gates\//, '门禁实现属于 apps/desktop/gates/，不得随应用交付'],
  [/^apps\/desktop\/runtime\/src\/(?:.+\/)?vendor\//, 'vendor 是构建生成物，只能输出到 apps/desktop/runtime/dist/vendor，不得再放进 src'],
  [/^apps\/desktop\/runtime\/dist\//, 'dist/ 是构建生成物（gitignore），不要入库'],
  [/\.mp4$/, '视频属于过程产物，不入库'],
  [/^CLAUDE\.md$/, 'CLAUDE.md 已禁用；开发约束见 README.md 与 docs/，不要新增 Claude 专用说明'],
  [/^\.claude\//, '.claude/ 已禁用；不要提交 Claude Code 配置/skill'],
];
for (const f of files) {
  for (const [re, msg] of forbidden) if (re.test(f)) problems.push(`${f}: ${msg}`);
  if (f.startsWith('apps/desktop/runtime/assets/') && !/^apps\/desktop\/runtime\/assets\/(fallback|tray)\//.test(f)) {
    problems.push(`${f}: apps/desktop/runtime/assets 只允许运行时兜底 fallback/ 与 tray/`);
  }
}

// 1b) 禁用 Claude 专用文件/目录：不仅检查已跟踪文件，也拦截工作区里重新生成的无跟踪文件。
for (const banned of ['CLAUDE.md', '.claude']) {
  if (existsSync(abs(banned))) {
    problems.push(`${banned}: 已禁用 Claude 专用文件/配置；请删除，开发代理统一遵循 AGENTS.md / README.md / docs/`);
  }
}

// 1c) 许可证：MITNC-1.0 必须保留排除条款，不能被悄悄改回普通 MIT。
const licenseText = existsSync(abs('LICENSE')) ? readFileSync(abs('LICENSE'), 'utf8') : '';
if (!/MIT \+ NO CLAUDE License \(MITNC-1\.0\)/.test(licenseText) || !/NO CLAUDE EXCLUSION/.test(licenseText)) {
  problems.push('LICENSE: 必须保留 MIT + NO CLAUDE License (MITNC-1.0) 与 NO CLAUDE EXCLUSION 条款');
}

// 2) 大文件入库（sheet 与图标白名单）
const MAX = 4 * 1024 * 1024;
const bigAllow = [/^packs\/.*\/sprites\//, /^extensions\/.*\/sprites\//, /\.icns$/];
for (const f of files) {
  let size = 0;
  try { size = statSync(abs(f)).size; } catch { continue; }
  if (size > MAX && !bigAllow.some((re) => re.test(f))) {
    problems.push(`${f}: ${(size / 1048576).toFixed(1)}MB 超过 4MB 入库上限`);
  }
}

// 3) 跨层引用：运行时不得依赖 tools/；pet-spec 纯函数层不得依赖 node:
for (const f of files) {
  if (f.startsWith('apps/desktop/runtime/src/') && f.endsWith('.js')) {
    const text = readFileSync(abs(f), 'utf8');
    if (/(require|from|import)[^\n]*['"][^'"]*tools\//.test(text)) {
      problems.push(`${f}: 运行时代码不得引用 tools/`);
    }
    if (/(require|from|import)[^\n]*['"][^'"]*gates\//.test(text)) {
      problems.push(`${f}: 运行时代码不得静态引用门禁套件（只能经 PET_GATE_ROOT 由 gate-suite 加载）`);
    }
  }
  if (f.startsWith('packages/pet-spec/src/') && f.endsWith('.ts') && !f.endsWith('.test.ts')) {
    const text = readFileSync(abs(f), 'utf8');
    if (/from\s+['"]node:|require\(['"]node:/.test(text)) {
      problems.push(`${f}: pet-spec 纯函数层不得依赖 node:`);
    }
  }
}

// 4) runtime/src 根只允许 main.js / preload.js：新代码必须归入功能模块目录
//    依据 docs/architecture/repo-layout.md「runtime/src 源码边界」
const ROOT_JS_ALLOW = new Set(['main.js', 'preload.js']);
const RUNTIME_SRC = 'apps/desktop/runtime/src/';
for (const f of files) {
  if (!f.startsWith(RUNTIME_SRC)) continue;
  const rel = f.slice(RUNTIME_SRC.length);
  if (!/\.(js|cjs|mjs)$/.test(rel)) continue;
  if (rel.includes('/')) continue; // 子目录归模块治理，这里只管根
  if (!ROOT_JS_ALLOW.has(rel)) {
    problems.push(`${f}: src 根只允许 main.js / preload.js，新代码请归入功能模块目录`);
  }
}

// 5) vendor 生成物治理：源码树不再提交生成的 vendor 副本（上面的 forbidden 规则守）；
//    唯一落盘位置是 apps/desktop/runtime/dist/vendor（gitignore）。清单由
//    tools/build/runtime-vendor-manifest.json 维护，构建产物缺失/陈旧/哈希不符时
//    `pnpm vendor:ensure` 会自动重建，`build_app.py` 在打包前再逐项校验。
//    第一方产物同时必须进入 runtime 的 workspace 依赖图，build/vendor 顺序由 pnpm 推导。
const vendorManifest = JSON.parse(readFileSync(abs('tools/build/runtime-vendor-manifest.json'), 'utf8'));
const runtimePackage = JSON.parse(readFileSync(abs('apps/desktop/runtime/package.json'), 'utf8'));
const runtimeDependencies = runtimePackage.dependencies || {};
const firstPartySources = new Set(
  vendorManifest.artifacts
    .map((artifact) => artifact.source)
    .filter((source) => typeof source === 'string' && source.startsWith('packages/')),
);
for (const source of firstPartySources) {
  const packageName = JSON.parse(readFileSync(abs(`${source}/package.json`), 'utf8')).name;
  if (runtimeDependencies[packageName] !== 'workspace:*') {
    problems.push(
      `apps/desktop/runtime/package.json: ${packageName} 必须以 workspace:* 声明（产物来源 ${source}）`,
    );
  }
}

if (problems.length) {
  console.error('[repo] 结构守门失败（见 docs/architecture/repo-layout.md）：');
  for (const p of [...new Set(problems)]) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`[repo] PASS（${files.length} 个跟踪文件）`);
