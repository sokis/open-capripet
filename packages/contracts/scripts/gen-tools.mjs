#!/usr/bin/env node
// gen-tools.mjs — 由 src/tools.ts + src/plugin-api.ts 生成 docs/agent/tools.json。
// --check：字节级对比，不一致就失败（pnpm test 用它防清单漂移）。
// 做法：typescript 只做类型擦除，写到临时目录并把相对 import 改写成 .mjs 再 import；
// 不改写源码、不缓存中间产物。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SRC_DIR = join(HERE, '..', 'src');
const OUT = join(ROOT, 'docs', 'agent', 'tools.json');
const CHECK = process.argv.includes('--check');
const FILES = ['tools.ts', 'plugin-api.ts'];

async function loadModules() {
  const dir = mkdtempSync(join(tmpdir(), 'xpet-tools-'));
  try {
    for (const file of FILES) {
      const source = readFileSync(join(SRC_DIR, file), 'utf8');
      const js = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: file,
      }).outputText.replace(/from '\.\/([a-z0-9-]+)\.ts'/g, "from './$1.mjs'");
      writeFileSync(join(dir, file.replace(/\.ts$/, '.mjs')), js, 'utf8');
    }
    const tools = await import(pathToFileURL(join(dir, 'tools.mjs')).href);
    const api = await import(pathToFileURL(join(dir, 'plugin-api.mjs')).href);
    return { tools, api };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const byId = (a, b) => a.id.localeCompare(b.id);

function buildManifest({ tools, api }) {
  return {
    version: tools.TOOLS_MANIFEST_VERSION,
    tools: [...tools.TOOLS].sort(byId),
    pluginApi: [...api.PLUGIN_API].sort(byId),
    agentPermissions: [...tools.AGENT_PERMISSIONS].sort(byId),
  };
}

function firstDiff(expected, actual) {
  const a = expected.split('\n');
  const b = actual.split('\n');
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return { line: i + 1, expected: a[i], actual: b[i] };
  }
  return null;
}

const mods = await loadModules();
const manifest = buildManifest(mods);
const text = `${JSON.stringify(manifest, null, 2)}\n`;

if (CHECK) {
  if (!existsSync(OUT)) {
    console.error(`[tools] 缺少生成物：${OUT}\n请运行 pnpm tools:gen`);
    process.exit(1);
  }
  const current = readFileSync(OUT, 'utf8');
  if (current === text) {
    console.log('[tools] PASS（工具清单与真源一致）');
    process.exit(0);
  }
  const diff = firstDiff(text, current);
  console.error('[tools] 工具清单与 src/tools.ts 不一致，请运行 pnpm tools:gen');
  if (diff) console.error(`  首个差异在第 ${diff.line} 行\n  期望: ${diff.expected}\n  实际: ${diff.actual}`);
  process.exit(1);
}

mkdirSync(join(ROOT, 'docs', 'agent'), { recursive: true });
writeFileSync(OUT, text, 'utf8');
console.log(`[tools] 已生成 ${OUT}（${manifest.tools.length} 个工具）`);
