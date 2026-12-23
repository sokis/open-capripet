#!/usr/bin/env node
// AI / 开发者的静态校验入口：只检查清单与文件，不执行插件。
// 用法：pnpm plugin:check <插件目录> [--json]
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  inspectDirectory,
  buildPassResult,
  buildFailResult,
  formatPassReport,
  formatFailure,
} = require('../dist/pet-plugins.cjs');

const args = process.argv.slice(2);
const json = args.includes('--json');
const dir = args.find((a) => !a.startsWith('--'));

if (!dir) {
  console.error('用法：pnpm plugin:check <插件目录> [--json]');
  process.exit(2);
}

try {
  const r = inspectDirectory(dir);
  if (json) {
    console.log(JSON.stringify(buildPassResult(r)));
  } else {
    for (const line of formatPassReport(r)) console.log(line);
  }
  process.exit(0);
} catch (error) {
  const code = error && error.code ? error.code : 'E_PLUGIN';
  const message = error && error.message ? error.message : String(error);
  if (json) {
    console.log(JSON.stringify(buildFailResult(code, message)));
  } else {
    for (const line of formatFailure(code, message)) console.log(line);
  }
  process.exit(1);
}
