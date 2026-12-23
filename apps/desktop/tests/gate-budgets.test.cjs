'use strict';
// 预算对账：契约 budgets 是 apps/desktop/gates/registry.js 预算的镜像，靠本测试对账。
// 执行器超时不得小于契约预算，否则门禁会在跑完前被宿主掐断。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../gate-contract.json');
const { GATES, BUDGETS } = require('../../../apps/desktop/gates/registry.js');

// 工具门禁 + legacy 取证门禁：有 dispatch、无契约条目、不参与 gate:all。
const TOOL_GATES = new Set(['traymenu', 'visual', 'roam', 'physics', 'awareness', 'motion', 'bubble-g0', 'bubble-g2', 'bubble-g3', 'bubble-g4']);

const gateSource = fs.readFileSync(
  path.resolve(__dirname, '../scripts/gate.mjs'),
  'utf8'
);

// gate.mjs 的 TIMEOUTS 块用锚定正则切取，避免 indexOf('};') 误判。
const timeoutsBlock = gateSource.match(/const TIMEOUTS\s*=\s*\{([\s\S]*?)\n\};/);
assert.ok(timeoutsBlock, 'gate.mjs 缺少可解析的 TIMEOUTS 块');
const timeouts = {};
for (const m of timeoutsBlock[1].matchAll(/'?([a-z-]+)'?:\s*(\d+)/g)) {
  timeouts[m[1]] = Number(m[2]);
}

// 默认超时也从 gate.mjs 派生，避免与执行器的 `TIMEOUTS[flag] ?? N` 双写。
const fallbackTimeout = Number(gateSource.match(/TIMEOUTS\[flag\]\s*\?\?\s*(\d+)/)?.[1]);
assert.ok(Number.isFinite(fallbackTimeout), '无法从 gate.mjs 解析默认超时');

test('预算与超时解析完整', () => {
  assert.ok(Object.keys(timeouts).length > 0, 'TIMEOUTS 解析为空');
  assert.ok(
    Object.keys(BUDGETS).length >= contract.flags.length,
    'registry.js 预算不完整'
  );
});

test('GATES 的每个 name 都在 BUDGETS 里（GATES ⊆ BUDGETS）', () => {
  for (const [name] of GATES) {
    assert.equal(
      typeof BUDGETS[name],
      'number',
      `门禁 ${name} 缺少预算，auto-exit 会静默回退 8000ms`
    );
  }
});

test('契约 budgets 的键与 flags 完全一致', () => {
  assert.ok(contract.budgets, '契约缺少 budgets');
  assert.deepEqual(
    Object.keys(contract.budgets).sort(),
    [...contract.flags].sort(),
    '契约 budgets 与 flags 键集合不一致'
  );
});

test('每个契约 flag 的注册表预算与契约 budgets 一致', () => {
  for (const flag of contract.flags) {
    assert.equal(typeof contract.budgets[flag], 'number', `契约 budgets 缺少 ${flag}`);
    assert.equal(
      BUDGETS[flag],
      contract.budgets[flag],
      `${flag} 预算不一致：registry=${BUDGETS[flag]} 契约=${contract.budgets[flag]}`
    );
  }
});

test('registry.js 没有白名单外的预算', () => {
  const known = new Set(contract.flags);
  for (const flag of Object.keys(BUDGETS)) {
    if (known.has(flag) || TOOL_GATES.has(flag)) continue;
    assert.fail(`registry.js 存在既无契约也不在工具门禁白名单的预算：--gate-${flag}`);
  }
});

test('契约预算严格小于执行器超时（缺省取自 gate.mjs）', () => {
  for (const flag of contract.flags) {
    const limit = timeouts[flag] ?? fallbackTimeout;
    assert.ok(
      contract.budgets[flag] < limit,
      `${flag} 契约预算 ${contract.budgets[flag]}ms 未严格小于执行器超时 ${limit}ms`
    );
  }
});
