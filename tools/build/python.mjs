#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const script = process.argv[2];
if (!script) {
  console.error('[python] 用法：node tools/build/python.mjs <script.py> [args...]');
  process.exit(1);
}

const venvPython = resolve(
  ROOT,
  '.pet-venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
const python = existsSync(venvPython)
  ? venvPython
  : process.platform === 'win32' ? 'python' : 'python3';
const result = spawnSync(python, [resolve(process.cwd(), script), ...process.argv.slice(3)], {
  cwd: ROOT,
  stdio: 'inherit',
});
if (result.error) {
  console.error(`[python] 无法启动 ${python}：${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
