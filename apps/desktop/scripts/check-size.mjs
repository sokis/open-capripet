#!/usr/bin/env node
// check-size.mjs — 文件体量守门：源文件超过 800 行即失败。
// 只防「拆分过的巨物再长回去」，不评判行为，也不是门禁；白名单随拆分逐步清空。
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const LIMIT = 800;

// 现有巨物：拆一个，删一行。白名单只允许缩小。
const ALLOW = new Set([
]);

const patrols = [
  'apps/desktop/runtime/src/**/*.js',
  'apps/desktop/gates/**/*.js',
  'packages/*/src/**/*.ts',
  'apps/*/src/**/*.{ts,tsx}',
];

const seen = new Set();
const bad = [];
for (const pattern of patrols) {
  for (const rel of globSync(pattern, { cwd: ROOT })) {
    if (rel.includes('vendor/') || rel.includes('node_modules/')) continue;
    const relNorm = rel.replaceAll('\\', '/');
    if (ALLOW.has(relNorm)) { seen.add(relNorm); continue; }
    const text = readFileSync(join(ROOT, relNorm), 'utf8');
    const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    if (lines > LIMIT) bad.push(`${relNorm}: ${lines} 行`);
  }
}

for (const rel of ALLOW) {
  if (!seen.has(rel)) console.log(`[size] 白名单项已失效，请删除：${rel}`);
}

if (bad.length) {
  console.error(`[size] 以下文件超过 ${LIMIT} 行，请拆分（或说明后加入白名单）：`);
  for (const line of bad) console.error(`  - ${line}`);
  process.exit(1);
}
console.log(`[size] PASS（上限 ${LIMIT} 行，白名单 ${ALLOW.size} 个）`);
