// 校验仓库根 envs/ 的内置情境：真实加载 + 以 capricorn 包为基准验证条件/白名单。
// 任何坏内容非零退出，app:build 在打包前调用，坏内容不出包。
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const dist = resolve(here, '../dist/pet-core.cjs');
if (!existsSync(dist)) {
  console.error('[env:check] 缺少构建产物 dist/pet-core.cjs，请先运行 pnpm core:build');
  process.exit(2);
}

const require = createRequire(import.meta.url);
const { loadPack, loadEnvsFrom } = require(dist);

const envRoot = resolve(repoRoot, 'envs');
try {
  if (!existsSync(envRoot)) throw new Error(`envs 目录不存在：${envRoot}`);
  const pack = loadPack(resolve(repoRoot, 'packs/capricorn'), { requireSprites: false });
  const { envs, issues } = loadEnvsFrom([envRoot], pack.manifest);
  if (issues.length) {
    console.error('[env:check] FAIL');
    for (const entry of issues) console.error(`[${entry.code}] ${entry.path || '<root>'}: ${entry.message}`);
    process.exit(1);
  }
  if (envs.length === 0) throw new Error('envs 目录下没有任何情境');
  const ids = envs.map((e) => e.env.id);
  if (new Set(ids).size !== ids.length) throw new Error(`情境 id 重复：${ids.join(', ')}`);
  const summary = envs.map((e) => `${e.env.id}(p=${e.env.priority})`).join(' ');
  console.log(`[env:check] PASS ${envs.length} 个情境：${summary}`);
} catch (error) {
  console.error('[env:check] FAIL', error instanceof Error ? error.message : String(error));
  process.exit(1);
}
