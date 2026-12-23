#!/usr/bin/env node
// 把仓库内 .githooks 安装为 git hooksPath。由 pnpm install 的 prepare 生命周期调用。
import { chmodSync, existsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const hooks = resolve(ROOT, '.githooks');

const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
  cwd: ROOT, stdio: 'ignore',
});
if (inside.status !== 0) {
  console.log('[hooks] 非 git 工作区，跳过 hook 安装');
  process.exit(0);
}
if (!existsSync(hooks)) {
  console.error(`[hooks] 缺少 ${hooks}`);
  process.exit(1);
}

const set = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], {
  cwd: ROOT, stdio: 'inherit',
});
if (set.status !== 0) process.exit(set.status || 1);

const hook = resolve(hooks, 'pre-push');
if (existsSync(hook) && (statSync(hook).mode & 0o111) === 0) {
  chmodSync(hook, 0o755);
}
console.log('[hooks] core.hooksPath=.githooks（pre-push 内容边界门禁已安装）');
