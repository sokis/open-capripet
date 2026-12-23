'use strict';
// 孤儿配置防回归：micro.boredAfterMs 从 S2 起无人读取（无聊 onset 改看 drives.boredom.riseAfterMs），
// 渲染器再出现引用就说明有人误把废弃键当成生效开关。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const rendererDir = path.resolve(__dirname, '../../../apps/desktop/runtime/src/renderer');

function collectJsFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

test('渲染器不再读取已弃用的 micro.boredAfterMs', () => {
  const offenders = collectJsFiles(rendererDir)
    .filter((file) => fs.readFileSync(file, 'utf8').includes('boredAfterMs'))
    .map((file) => path.relative(rendererDir, file));
  assert.deepEqual(
    offenders,
    [],
    `以下渲染器文件仍引用 boredAfterMs（已弃用，请改用 behaviors.drives.boredom.riseAfterMs）：${offenders.join(', ')}`,
  );
});
