import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../dist/pet-core.cjs');
if (!existsSync(dist)) {
  console.error('[pack:check] 缺少构建产物 dist/pet-core.cjs，请先运行 pnpm core:build');
  process.exit(2);
}

const require = createRequire(import.meta.url);
const { loadPack } = require(dist);

const args = process.argv.slice(2);
const positional = args.filter((arg) => !arg.startsWith('--'));
const unknownFlags = args.filter((arg) => arg.startsWith('--') && arg !== '--assets');
const withAssets = args.includes('--assets');
const valid = positional.length === 1 && unknownFlags.length === 0 && args.length === 1 + (withAssets ? 1 : 0);
if (!valid) {
  console.error('用法: pnpm pack:check <pack-dir> [--assets]');
  process.exit(2);
}
const dir = positional[0];

try {
  const loaded = loadPack(resolve(dir), { requireSprites: withAssets });
  console.log(
    `[pack:check] PASS ${loaded.manifest.id} states=${Object.keys(loaded.manifest.animations).length} files=${loaded.files.length} digest=${loaded.digest.slice(0, 12)}`,
  );
} catch (error) {
  console.error('[pack:check] FAIL');
  const issues = error && Array.isArray(error.issues) ? error.issues : null;
  if (issues) {
    for (const entry of issues) {
      console.error(`[${entry.code}] ${entry.path || '<root>'}: ${entry.message}`);
    }
  } else {
    console.error(error instanceof Error ? error.message : String(error));
  }
  process.exit(1);
}
