'use strict';
// 门禁位置边界：实现留在仓库的 apps/desktop/gates，验收时才由宿主按需加载；
// 生产 .app 的 src 里不得再出现门禁套件。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadGateSuite } = require('../runtime/src/hostkit/gate-suite.js');

const gatesRoot = path.resolve(__dirname, '../gates');
const runtimeSrc = path.resolve(__dirname, '../runtime/src');
process.env.PET_RUNTIME_ROOT = runtimeSrc;

test('没有 PET_GATE_ROOT 时生产者不加载门禁套件', () => {
  assert.equal(loadGateSuite({}), null);
  assert.equal(loadGateSuite({ PET_GATE_ROOT: path.join(gatesRoot, 'missing') }), null);
});

test('PET_GATE_ROOT 指向仓库门禁时加载 registry 与上下文', () => {
  const suite = loadGateSuite({ PET_GATE_ROOT: gatesRoot });
  assert.ok(suite);
  assert.equal(typeof suite.registerGates, 'function');
  assert.equal(typeof suite.setGateContext, 'function');
  assert.equal(typeof suite.loadGate, 'function');
  assert.ok(suite.GATES.some(([name]) => name === 'feel'));
});

test('门禁从仓库目录仍能解析运行时代码', () => {
  const petDrive = require('../gates/pet-drive.js');
  assert.equal(typeof petDrive.runPetDriveGate, 'function');
});

test('门禁按宿主传入的根目录复用同一个运行时模块实例', () => {
  const { runtimeRequire } = require('../gates/runtime.js');
  const appNotify = require('../runtime/src/hostkit/notify.js');
  assert.equal(runtimeRequire('hostkit/notify.js'), appNotify);
});

test('门禁实现不在运行时 src 中', () => {
  assert.equal(fs.existsSync(path.resolve(__dirname, '../runtime/src/gates')), false);
  assert.equal(fs.existsSync(path.join(gatesRoot, 'registry.js')), true);
});
