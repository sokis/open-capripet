'use strict';
// 契约对账：结论行是门禁执行器判断「是否跑完」的唯一依据，必须与契约 flag 一一对应。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../gate-contract.json');

const conclusions = contract.conclusions || {};
const gatesDir = path.resolve(__dirname, '../../../apps/desktop/gates');
// 先剥块注释，再去行注释（排除 ://），结论 token 只出现在注释里不算真实输出。
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((line) => line.replace(/(^|[^:])\/\/.*$/, '$1'))
  .join('\n');
const gatesSource = fs.readdirSync(gatesDir)
  .filter((name) => name.endsWith('.js'))
  .map((name) => stripComments(fs.readFileSync(path.join(gatesDir, name), 'utf8')))
  .join('\n');

test('每个契约 flag 都有可编译的结论行，且结论行不超出契约', () => {
  const flags = new Set(contract.flags);
  for (const flag of contract.flags) {
    const c = conclusions[flag];
    assert.ok(c, `缺少 flag ${flag} 的 conclusions 条目`);
    assert.equal(typeof c.line, 'string', `${flag}.line 必须是字符串`);
    assert.doesNotThrow(() => new RegExp(c.line), `${flag}.line 不是合法正则`);
    if (c.pass !== undefined) {
      assert.equal(typeof c.pass, 'string', `${flag}.pass 必须是字符串`);
      assert.ok(c.pass.trim(), `${flag}.pass 不能为空白`);
      assert.doesNotThrow(() => new RegExp(c.pass), `${flag}.pass 不是合法正则`);
    }
  }
  for (const key of Object.keys(conclusions)) {
    assert.ok(flags.has(key), `conclusions 含契约外 flag: ${key}`);
  }
});

test('结论行形状正确，且 pass 能匹配自己 line 的 PASS 变体', () => {
  for (const flag of contract.flags) {
    const c = conclusions[flag];
    assert.ok(c.line && c.line.trim(), `${flag}.line 不能为空`);
    if (flag === 'tray') {
      assert.equal(c.line, 'TRAY quit-test', 'tray 结论行必须是 TRAY quit-test');
    } else {
      assert.match(c.line, /^[A-Z][A-Z0-9-]*-GATE \(PASS\|FAIL\)$/, `${flag}.line 形状不合法`);
    }
    if (c.pass !== undefined) {
      const passSample = c.line.replace('(PASS|FAIL)', 'PASS');
      assert.ok(new RegExp(c.pass).test(passSample), `${flag}.pass 匹配不到自己 line 的 PASS 变体`);
    }
  }
});

test('每个结论行的 token 都真实出现在门禁源码中', () => {
  for (const flag of contract.flags) {
    const c = conclusions[flag];
    const token = flag === 'tray' ? 'TRAY quit-test' : c.line.split(' ')[0];
    assert.ok(gatesSource.includes(token), `${flag} 的结论 token「${token}」在 apps/desktop/gates/*.js 中不存在`);
  }
});

test('所有 pass 正则互不重复', () => {
  const passes = Object.values(conclusions)
    .map((c) => c.pass)
    .filter((p) => typeof p === 'string');
  assert.equal(new Set(passes).size, passes.length, `pass 正则存在重复: ${passes.join(' | ')}`);
});
