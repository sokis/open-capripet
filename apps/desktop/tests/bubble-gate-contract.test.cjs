'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../gate-contract.json');
const { GATES } = require('../gates/registry.js');

const sourcePath = path.resolve(__dirname, '../gates/bubble.js');

test('正式 bubble 门禁进入契约与注册表', () => {
  assert.ok(contract.flags.includes('bubble'));
  assert.ok(GATES.some(([name]) => name === 'bubble'));
});

test('正式 bubble 门禁复用几何、动作与键盘真实套件', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  for (const suite of ['runBubbleG2Suite', 'runBubbleG3Suite', 'runBubbleG4Suite']) {
    assert.match(source, new RegExp(`\\b${suite}\\b`), `缺少 ${suite}`);
  }
});

test('正式 bubble 门禁覆盖流式、重载、资源与性能出口', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  for (const check of [
    'stream-preserves-reading',
    'stream-final-once',
    'reload-restores-window',
    'reload-closes-actions',
    'stress-resources',
    'performance-budget',
  ]) {
    assert.ok(source.includes(check), `缺少验收项 ${check}`);
  }
  assert.match(source, /for\s*\([^)]*<\s*20[);]/, '必须执行 20 次真实扩收');
});
