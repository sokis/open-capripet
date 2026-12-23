import { describe, expect, it } from 'vitest';
import {
  PLUGIN_CHECK_DOC,
  buildFailResult,
  buildPassResult,
  formatFailure,
  formatPassReport,
  hintForErrorCode,
  summarizePlugin,
  type CheckSummaryInput,
} from './diagnose.ts';

const fullManifest: CheckSummaryInput = {
  panel: [
    { id: 'items', kind: 'list', zone: 'pet' },
    { id: 'add', kind: 'form', zone: 'pet' },
  ],
  settings: [{ key: 'a' }, { key: 'b' }],
  contributions: {
    commands: [{ id: 'listItems' }, { id: 'addItem' }],
    botTools: [{ id: 'addItem' }],
  },
};

describe('summarizePlugin（PASS 摘要）', () => {
  it('统计 panel 页数/类型、settings 项数、commands/botTools 数', () => {
    const s = summarizePlugin(fullManifest);
    expect(s.panel).toEqual({
      count: 2,
      kinds: { list: 1, form: 1 },
      pages: [
        { id: 'items', kind: 'list', zone: 'pet' },
        { id: 'add', kind: 'form', zone: 'pet' },
      ],
    });
    expect(s.settings).toBe(2);
    expect(s.contributions).toEqual({ commands: 2, botTools: 1 });
    expect(s.text).toBe('panel 2 页（list×1、form×1） · settings 2 项 · commands 2 个 · botTools 1 个');
  });

  it('空清单也有可读摘要', () => {
    const s = summarizePlugin({});
    expect(s.panel).toEqual({ count: 0, kinds: {}, pages: [] });
    expect(s.settings).toBe(0);
    expect(s.contributions).toEqual({ commands: 0, botTools: 0 });
    expect(s.text).toBe('panel 0 页（无） · settings 0 项 · commands 0 个 · botTools 0 个');
  });

  it('kind 计数固定顺序、pages 保留声明顺序', () => {
    const s = summarizePlugin({
      panel: [
        { id: 'f', kind: 'form', zone: 'pet' },
        { id: 'l', kind: 'list', zone: 'settings' },
        { id: 'i', kind: 'info', zone: 'pet' },
      ],
    });
    expect(Object.keys(s.panel.kinds)).toEqual(['info', 'list', 'form']);
    expect(s.panel.pages.map((p) => p.id)).toEqual(['f', 'l', 'i']);
    expect(s.text).toContain('panel 3 页（info×1、list×1、form×1）');
  });
});

describe('hintForErrorCode（作者提示）', () => {
  const codes = [
    'E_PLUGIN_PERMISSION', 'E_PLUGIN_CAPABILITY', 'E_PLUGIN_PANEL', 'E_PLUGIN_CONTRIBUTION',
    'E_PLUGIN_SETTINGS', 'E_PLUGIN_JSON', 'E_PLUGIN_ID', 'E_PLUGIN_RESERVED', 'E_PLUGIN_NAME',
    'E_PLUGIN_VERSION', 'E_PLUGIN_API', 'E_PLUGIN_KIND', 'E_PLUGIN_PATH', 'E_PLUGIN_MAIN',
    'E_PLUGIN_TIER', 'E_PLUGIN_SIZE', 'E_PLUGIN_NOT_FOUND', 'E_PLUGIN_EXISTS', 'E_PLUGIN_LIMIT',
  ];

  it('每个已知错误码都有专门提示，不回落到通用文案', () => {
    const fallback = hintForErrorCode('E_PLUGIN_UNKNOWN');
    for (const code of codes) {
      const hint = hintForErrorCode(code);
      expect(hint.length).toBeGreaterThan(8);
      expect(hint).not.toBe(fallback);
      expect(hint).not.toContain('E_PLUGIN_');
    }
  });

  it('权限提示：检查权限名 + 内置专用权限不能用于第三方', () => {
    const hint = hintForErrorCode('E_PLUGIN_PERMISSION');
    expect(hint).toContain('permissions');
    expect(hint).toContain('内置专用');
    expect(hint).toContain('第三方');
    expect(hint).toContain('ai.chat');
  });

  it('panel 提示：command 引用 / fields / kind', () => {
    const hint = hintForErrorCode('E_PLUGIN_PANEL');
    expect(hint).toContain('command');
    expect(hint).toContain('fields');
    expect(hint).toContain('list');
    expect(hint).toContain('form');
    expect(hint).toContain('contributions.commands');
  });

  it('contribution 提示：commands / botTools / schema', () => {
    const hint = hintForErrorCode('E_PLUGIN_CONTRIBUTION');
    expect(hint).toContain('commands');
    expect(hint).toContain('botTools');
    expect(hint).toContain('schema');
  });

  it('settings 提示：plugin.settings 权限', () => {
    expect(hintForErrorCode('E_PLUGIN_SETTINGS')).toContain('plugin.settings');
  });

  it('未知错误码有兜底提示', () => {
    const hint = hintForErrorCode('E_PLUGIN');
    expect(hint).toContain('plugin:check');
    expect(hintForErrorCode('')).toBe(hint);
  });
});

describe('buildPassResult / buildFailResult（--json）', () => {
  const manifest = {
    id: 'panel-demo',
    name: '清单示例',
    version: '0.1.0',
    permissions: ['plugin.storage'],
    panel: [
      { id: 'items', label: '清单', kind: 'list', zone: 'pet', command: 'listItems' },
      { id: 'add', label: '添加', kind: 'form', zone: 'pet', command: 'addItem', fields: [] },
    ],
    contributions: { commands: [{ id: 'listItems' }, { id: 'addItem' }] },
  };
  const inspected = {
    manifest,
    files: ['README.md', 'main.js', 'plugin.json'],
    root: '/tmp/panel-demo',
  } as unknown as Parameters<typeof buildPassResult>[0];

  it('成功结果保留原有字段并追加摘要字段', () => {
    const r = buildPassResult(inspected);
    expect(r).toMatchObject({
      ok: true,
      id: 'panel-demo',
      name: '清单示例',
      version: '0.1.0',
      permissions: ['plugin.storage'],
      files: ['README.md', 'main.js', 'plugin.json'],
      dir: '/tmp/panel-demo',
    });
    expect(r.panel).toEqual({
      count: 2,
      kinds: { list: 1, form: 1 },
      pages: [
        { id: 'items', kind: 'list', zone: 'pet' },
        { id: 'add', kind: 'form', zone: 'pet' },
      ],
    });
    expect(r.settings).toBe(0);
    expect(r.contributions).toEqual({ commands: 2, botTools: 0 });
    expect(r.summary).toBe('panel 2 页（list×1、form×1） · settings 0 项 · commands 2 个 · botTools 0 个');
    // 必须是可 JSON 序列化的普通对象。
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it('失败结果含 code/message/hint', () => {
    const r = buildFailResult('E_PLUGIN_PANEL', 'panel[0].kind：kind 必须是 chat/info/list/form');
    expect(r).toEqual({
      ok: false,
      code: 'E_PLUGIN_PANEL',
      message: 'panel[0].kind：kind 必须是 chat/info/list/form',
      hint: hintForErrorCode('E_PLUGIN_PANEL'),
    });
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});

describe('文本输出（PASS / FAIL）', () => {
  it('PASS：原 PASS 行 + 摘要行 + 文件列表', () => {
    const inspected = {
      manifest: {
        id: 'panel-demo',
        name: '清单示例',
        version: '0.1.0',
        permissions: ['plugin.storage'],
        panel: [
          { id: 'items', kind: 'list', zone: 'pet' },
          { id: 'add', kind: 'form', zone: 'pet' },
        ],
        contributions: { commands: [{ id: 'a' }, { id: 'b' }], botTools: [] },
      },
      files: ['README.md', 'main.js', 'plugin.json'],
      root: '/tmp/panel-demo',
    } as unknown as Parameters<typeof formatPassReport>[0];
    const lines = formatPassReport(inspected);
    expect(lines[0]).toBe('PASS panel-demo v0.1.0 permissions=plugin.storage files=3');
    expect(lines[1]).toBe('摘要：panel 2 页（list×1、form×1） · settings 0 项 · commands 2 个 · botTools 0 个');
    expect(lines.slice(2)).toEqual(['  README.md', '  main.js', '  plugin.json']);
  });

  it('FAIL：FAIL 行 + 提示 + 文档路径，且提示随错误码变化', () => {
    const lines = formatFailure('E_PLUGIN_PERMISSION', 'permissions：权限仅内置插件可用：ai.chat');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('FAIL E_PLUGIN_PERMISSION permissions：权限仅内置插件可用：ai.chat');
    expect(lines[1]).toBe(`提示：${hintForErrorCode('E_PLUGIN_PERMISSION')}`);
    expect(lines[2]).toBe(`文档：${PLUGIN_CHECK_DOC}`);
    expect(PLUGIN_CHECK_DOC).toBe('docs/plugins/authoring.md');
    expect(formatFailure('E_PLUGIN_PANEL', 'x')[1]).not.toBe(lines[1]);
  });
});
