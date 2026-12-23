'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

describe('gate:changed examples rule', () => {
  it('plugins/examples 命中 plugin-dev / plugin-settings，不再落到默认运动门禁', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    assert.equal(typeof mod.flagsForChangedFiles, 'function');
    const flags = mod.flagsForChangedFiles(['plugins/examples/event-ping/main.js']);
    assert.ok(flags.includes('plugins'));
    assert.ok(flags.includes('plugin-dev'));
    assert.ok(flags.includes('plugin-settings'));
    assert.ok(!flags.includes('motion-visual'));
    assert.ok(!flags.includes('feel'));
  });

  it('旧路径 examples/ 不再命中插件规则', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    const flags = mod.flagsForChangedFiles(['examples/event-ping/main.js']);
    assert.ok(!flags.includes('plugin-dev'));
    assert.ok(!flags.includes('plugin-settings'));
  });
});

describe('gate:changed M5.5 bot-contrib rule', () => {
  it('body/contributions.js 命中 body 与 bot-contrib', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    const flags = mod.flagsForChangedFiles(['apps/desktop/runtime/src/body/contributions.js']);
    assert.ok(flags.includes('body'));
    assert.ok(flags.includes('bot-contrib'));
  });

  it('packages/pet-kernel/src/sandbox.node.ts 命中 kernel / plugins / bot-contrib', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    const flags = mod.flagsForChangedFiles(['packages/pet-kernel/src/sandbox.node.ts']);
    assert.ok(flags.includes('kernel'));
    assert.ok(flags.includes('plugins'));
    assert.ok(flags.includes('bot-contrib'));
  });

  it('src/main.js（根文件）也能命中 bot-contrib 等接线门禁', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    const flags = mod.flagsForChangedFiles(['apps/desktop/runtime/src/main.js']);
    assert.ok(flags.includes('bot-contrib'));
    assert.ok(flags.includes('bot'));
    assert.ok(flags.includes('chat'));
  });
});

describe('gate:changed W2 plugin-author rule', () => {
  it('renderer/plugin-pages.js 命中 plugin-author 与 panel 相关门禁', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    const flags = mod.flagsForChangedFiles(['apps/desktop/runtime/src/renderer/plugin-pages.js']);
    assert.ok(flags.includes('plugin-author'));
    assert.ok(flags.includes('bot'));
  });

  it('plugin-host/ipc.js 与示例插件命中 plugin-author', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    const host = mod.flagsForChangedFiles(['apps/desktop/runtime/src/plugin-host/ipc.js']);
    assert.ok(host.includes('plugin-author'));
    assert.ok(host.includes('plugins'));
    const example = mod.flagsForChangedFiles(['plugins/examples/focus-timer/main.js']);
    assert.ok(example.includes('plugin-author'));
    assert.ok(example.includes('plugins'));
  });
});

describe('gate:changed B1 pet-bot rule', () => {
  const b1Files = [
    'apps/desktop/gates/b1.js',
    'apps/desktop/runtime/src/body/providers/assistant.js',
    'apps/desktop/runtime/src/bot/tools.js',
    'apps/desktop/runtime/src/assistant/inbox.js',
    'apps/desktop/runtime/src/renderer/assistant.js',
    'apps/desktop/runtime/src/main.js',
    'apps/desktop/runtime/src/chat/session.js',
    'apps/desktop/runtime/src/plugin-host/tasks.js',
    'packages/contracts/src/body.ts',
  ];

  it('B1 改动面命中 b1，并保留原有相关门禁', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    for (const file of b1Files) {
      const flags = mod.flagsForChangedFiles([file]);
      assert.ok(flags.includes('b1'), `${file} 应命中 b1，实际 ${flags.join(',')}`);
    }
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/body/percept.js']).includes('body'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/assistant/inbox.js']).includes('assistant'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/bot/tools.js']).includes('bot'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/main.js']).includes('chat'));
    assert.ok(mod.flagsForChangedFiles(['packages/contracts/src/body.ts']).includes('body'));
    assert.ok(mod.flagsForChangedFiles(['packages/pet-kernel/src/sandbox.node.ts']).includes('b1'));
    assert.ok(mod.flagsForChangedFiles(['plugins/builtin/ai-companion/plugin.json']).includes('b1'));
  });

  it('不把 b1 误伤到无关改动（envs / 旧 examples / docs）', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    const envs = mod.flagsForChangedFiles(['envs/focus/env.json']);
    assert.ok(envs.includes('env'));
    assert.ok(!envs.includes('b1'));
    const legacyExamples = mod.flagsForChangedFiles(['examples/event-ping/main.js']);
    assert.ok(!legacyExamples.includes('b1'));
    const pack = mod.flagsForChangedFiles(['packs/capricorn/pack.json']);
    assert.ok(pack.includes('pack'));
    assert.ok(!pack.includes('b1'));
  });
});

describe('gate:changed B1 admin rule', () => {
  const adminFiles = [
    'apps/desktop/gates/b1-admin.js',
    'apps/desktop/runtime/src/bot/admin-tools.js',
    'apps/desktop/runtime/src/body/providers/assistant.js',
    'apps/desktop/runtime/src/body/providers/platform.js',
    'apps/desktop/runtime/src/chat/session.js',
    'apps/desktop/runtime/src/bot/tools.js',
    'apps/desktop/runtime/src/bot/routines.js',
    'apps/desktop/runtime/src/bot/skills.js',
    'apps/desktop/runtime/src/plugin-host/manager.js',
    'apps/desktop/runtime/src/main.js',
    'packages/contracts/src/body.ts',
    'packages/pet-kernel/src/sandbox.node.ts',
    'plugins/builtin/ai-companion/plugin.json',
    'plugins/examples/focus-timer/main.js',
  ];

  it('B1 第二波改动面命中 b1-admin，并保留原有相关门禁', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    for (const file of adminFiles) {
      const flags = mod.flagsForChangedFiles([file]);
      assert.ok(flags.includes('b1-admin'), `${file} 应命中 b1-admin，实际 ${flags.join(',')}`);
    }
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/bot/admin-tools.js']).includes('bot'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/body/providers/platform.js']).includes('body'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/main.js']).includes('chat'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/plugin-host/manager.js']).includes('plugins'));
    assert.ok(mod.flagsForChangedFiles(['packages/contracts/src/body.ts']).includes('body'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/gates/b1-admin.js']).includes('b1'));
  });

  it('不把 b1-admin 误伤到无关改动（envs / 旧 examples / docs / packs）', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    for (const file of ['envs/focus/env.json', 'examples/event-ping/main.js', 'docs/README.md', 'packs/capricorn/pack.json']) {
      const flags = mod.flagsForChangedFiles([file]);
      assert.ok(!flags.includes('b1-admin'), `${file} 不应命中 b1-admin，实际 ${flags.join(',')}`);
    }
  });
});

describe('gate:changed B1 tail rule', () => {
  const tailFiles = [
    'apps/desktop/gates/b1-tail.js',
    'apps/desktop/runtime/src/bot/tail-tools.js',
    'apps/desktop/runtime/src/bot/tools.js',
    'apps/desktop/runtime/src/assistant/rules.js',
    'apps/desktop/runtime/src/assistant/card-actions.js',
    'apps/desktop/runtime/src/voice/index.js',
    'apps/desktop/runtime/src/body/actuator.js',
    'apps/desktop/runtime/src/pets/drive.js',
    'apps/desktop/runtime/src/body/providers/assistant.js',
    'apps/desktop/runtime/src/body/providers/platform.js',
    'apps/desktop/runtime/src/chat/session.js',
    'apps/desktop/runtime/src/main.js',
    'packages/contracts/src/body.ts',
    'packages/pet-kernel/src/sandbox.node.ts',
    'plugins/builtin/ai-companion/plugin.json',
    'plugins/examples/focus-timer/main.js',
  ];

  it('B1 第三波改动面命中 b1-tail，并保留原有相关门禁', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    for (const file of tailFiles) {
      const flags = mod.flagsForChangedFiles([file]);
      assert.ok(flags.includes('b1-tail'), `${file} 应命中 b1-tail，实际 ${flags.join(',')}`);
    }
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/voice/index.js']).includes('assistant'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/pets/drive.js']).includes('bot'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/assistant/rules.js']).includes('assistant'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/body/actuator.js']).includes('body'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/gates/b1-tail.js']).includes('b1'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/main.js']).includes('chat'));
  });

  it('不把 b1-tail 误伤到无关改动（envs / 旧 examples / docs / packs）', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    for (const file of ['envs/focus/env.json', 'examples/event-ping/main.js', 'docs/README.md', 'packs/capricorn/pack.json']) {
      const flags = mod.flagsForChangedFiles([file]);
      assert.ok(!flags.includes('b1-tail'), `${file} 不应命中 b1-tail，实际 ${flags.join(',')}`);
    }
  });
});

describe('gate:changed W3 contribution-index/host-events rule', () => {
  const w3Files = [
    'apps/desktop/gates/w3.js',
    'apps/desktop/runtime/src/plugin-host/manager.js',
    'apps/desktop/runtime/src/plugin-host/contribution-index.js',
    'apps/desktop/runtime/src/plugin-host/host-api.js',
    'apps/desktop/runtime/src/plugin-host/ipc.js',
    'apps/desktop/runtime/src/renderer/panel-activity.js',
    'apps/desktop/runtime/src/preload.js',
    'apps/desktop/runtime/src/bot/admin-tools.js',
    'apps/desktop/runtime/src/bot/tool-contracts.js',
    'packages/pet-kernel/src/sandbox.node.ts',
    'packages/pet-plugin-sdk/src/capabilities.ts',
    'packages/contracts/src/body.ts',
    'apps/desktop/runtime/tests/plugin-host/contribution-index.test.js',
    'docs/plugins/authoring.md',
  ];

  it('W3 改动面命中 w3，并保留原有相关门禁', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    for (const file of w3Files) {
      const flags = mod.flagsForChangedFiles([file]);
      assert.ok(flags.includes('w3'), `${file} 应命中 w3，实际 ${flags.join(',')}`);
    }
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/plugin-host/contribution-index.js']).includes('plugins'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/renderer/panel-activity.js']).includes('bot'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/preload.js']).includes('plugins'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/src/bot/admin-tools.js']).includes('bot'));
    assert.ok(mod.flagsForChangedFiles(['packages/pet-kernel/src/sandbox.node.ts']).includes('kernel'));
    assert.ok(mod.flagsForChangedFiles(['apps/desktop/runtime/tests/plugin-host/contribution-index.test.js']).includes('plugins'));
  });

  it('不把 w3 误伤到无关改动（envs / 旧 examples / docs README / packs）', async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../scripts/gate.mjs')).href);
    for (const file of ['envs/focus/env.json', 'examples/event-ping/main.js', 'docs/README.md', 'README.md', 'packs/capricorn/pack.json']) {
      const flags = mod.flagsForChangedFiles([file]);
      assert.ok(!flags.includes('w3'), `${file} 不应命中 w3，实际 ${flags.join(',')}`);
    }
  });
});
