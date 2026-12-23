import { describe, expect, it } from 'vitest';
import { BUILTIN_ONLY_PERMISSIONS, PLUGIN_API_VERSION, validateManifest } from './manifest.ts';

const base = {
  id: 'focus-timer',
  name: '专注计时器',
  version: '1.0.0',
  apiVersion: PLUGIN_API_VERSION,
  main: 'main.js',
  capabilities: ['tray.contribution'],
  permissions: ['tray.contribution', 'notify.bubble'],
};

type Result = ReturnType<typeof validateManifest>;

const commands = {
  commands: [
    { id: 'listItems', label: '读取清单' },
    { id: 'addItem', label: '添加清单项' },
  ],
};

const selectOptions = [
  { value: 'a', label: '甲' },
  { value: 'b', label: '乙' },
];

const formWith = (fields: unknown[], extra: Record<string, unknown> = {}): Result =>
  validateManifest({
    ...base,
    contributions: commands,
    panel: [{ id: 'add', label: '添加', kind: 'form', zone: 'pet', command: 'addItem', fields, ...extra }],
  });

const expectIssue = (result: Result, code: string, field: string): void => {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.issues).toContainEqual(expect.objectContaining({ code, field }));
  }
};

describe('validateManifest', () => {
  it('接受合法清单', () => {
    const r = validateManifest(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.id).toBe('focus-timer');
  });

  it('拒绝非法 id 与保留 id', () => {
    const bad = validateManifest({ ...base, id: 'Bad ID' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]?.code).toBe('E_PLUGIN_ID');
    const reserved = validateManifest({ ...base, id: 'weather-visual' });
    expect(reserved.ok).toBe(false);
    if (!reserved.ok) expect(reserved.issues[0]?.code).toBe('E_PLUGIN_RESERVED');
    // 'host' 是宿主事件来源哨兵（M5.3），插件 id 不得占用。
    const host = validateManifest({ ...base, id: 'host' });
    expect(host.ok).toBe(false);
    if (!host.ok) expect(host.issues[0]?.code).toBe('E_PLUGIN_RESERVED');
  });

  it('拒绝未知权限与能力未授权', () => {
    const unknown = validateManifest({ ...base, permissions: ['fs.write'] });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.issues[0]?.code).toBe('E_PLUGIN_PERMISSION');
    const cap = validateManifest({ ...base, permissions: ['notify.bubble'] });
    expect(cap.ok).toBe(false);
    if (!cap.ok) expect(cap.issues[0]?.code).toBe('E_PLUGIN_CAPABILITY');
  });

  it('拒绝路径穿越与绝对路径', () => {
    for (const main of ['../evil.js', '/tmp/evil.js', 'a\\b.js', './x.js']) {
      const r = validateManifest({ ...base, main });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.issues[0]?.code).toBe('E_PLUGIN_PATH');
    }
  });

  it('拒绝缺失字段、版本与 API 不匹配', () => {
    expect(validateManifest(null).ok).toBe(false);
    expect(validateManifest({ ...base, version: '1.0' }).ok).toBe(false);
    expect(validateManifest({ ...base, apiVersion: 2 }).ok).toBe(false);
    expect(validateManifest({ ...base, main: 'main.ts' }).ok).toBe(false);
  });

  it('接受声明 settings 的清单，并要求 plugin.settings 权限', () => {
    const ok = validateManifest({
      ...base,
      permissions: ['tray.contribution', 'plugin.settings'],
      settings: [{ key: 'interval', label: '间隔', type: 'number', default: 30 }],
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.settings?.[0]?.key).toBe('interval');

    const missing = validateManifest({
      ...base,
      settings: [{ key: 'interval', label: '间隔', type: 'number', default: 30 }],
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.issues.some((i) => i.code === 'E_PLUGIN_SETTINGS')).toBe(true);
  });

  it('拒绝非法 settings 并给出字段路径', () => {
    const bad = validateManifest({
      ...base,
      permissions: ['tray.contribution', 'plugin.settings'],
      settings: [{ key: 'interval', label: '间隔', type: 'number', default: '30' }],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]?.field).toBe('settings[0].default');
  });

  it('接受 info 面板（pet/settings），拒绝 main、未知字段与非法 kind/zone', () => {
    const info = validateManifest({
      ...base,
      panel: [{ id: 'about', label: '说明', kind: 'info', zone: 'pet' }],
    });
    expect(info.ok).toBe(true);
    if (info.ok) expect(info.value.panel?.[0]?.label).toBe('说明');
    expect(validateManifest({ ...base, panel: [{ id: 'about', label: '说明', kind: 'info', zone: 'settings' }] }).ok).toBe(true);

    expectIssue(
      validateManifest({ ...base, panel: [{ id: 'about', label: '说明', kind: 'info', zone: 'main' }] }),
      'E_PLUGIN_PANEL', 'panel[0].zone',
    );
    expectIssue(
      validateManifest({ ...base, panel: [{ id: 'about', label: '说明', kind: 'info', zone: 'sidebar' }] }),
      'E_PLUGIN_PANEL', 'panel[0].zone',
    );
    expectIssue(
      validateManifest({ ...base, panel: [{ id: 'about', label: '说明', kind: 'table', zone: 'pet' }] }),
      'E_PLUGIN_PANEL', 'panel[0].kind',
    );
    // info 只有公共字段：command/fields/submitLabel 都是未知字段。
    for (const extra of [{ command: 'listItems' }, { fields: [] }, { submitLabel: '提交' }, { foo: 1 }]) {
      const r = validateManifest({ ...base, panel: [{ id: 'about', label: '说明', kind: 'info', zone: 'pet', ...extra }] });
      expectIssue(r, 'E_PLUGIN_PANEL', `panel[0].${Object.keys(extra)[0]}`);
    }
  });

  it('仅 builtin 清单可声明 chat main 与内置专用权限', () => {
    const chatPanel = [{ id: 'companion', label: '陪伴', kind: 'chat', zone: 'main', order: 20 }];
    const builtinManifest = {
      ...base,
      permissions: ['tray.contribution', 'ai.chat', 'ui.push'],
      panel: chatPanel,
    };

    const builtinChat = validateManifest(builtinManifest, { source: 'builtin' });
    expect(builtinChat.ok).toBe(true);
    if (builtinChat.ok) expect(builtinChat.value.panel?.[0]?.kind).toBe('chat');

    // 缺省来源按 thirdparty：内置专用权限在前门被拒，不再落到 chat 面板权限检查。
    const thirdparty = validateManifest(builtinManifest);
    expect(thirdparty.ok).toBe(false);
    if (!thirdparty.ok) {
      const gate = thirdparty.issues.find((i) => i.code === 'E_PLUGIN_PERMISSION' && i.field === 'permissions');
      expect(gate?.message).toContain('权限仅内置插件可用');
      expect(gate?.message).toContain('ai.chat');
      expect(gate?.message).toContain('ui.push');
      expect(thirdparty.issues.some((i) => i.code === 'E_PLUGIN_PANEL')).toBe(false);
    }

    // 第三方不声明内置专用权限时，chat main 因缺 ai.chat/ui.push 被面板校验拒绝。
    const noPerm = validateManifest({ ...base, panel: chatPanel });
    expectIssue(noPerm, 'E_PLUGIN_PANEL', 'panel[0].kind');

    // builtin 也必须满足 chat 的既有要求：权限齐全 + 只能 main。
    expectIssue(validateManifest({ ...base, panel: chatPanel }, { source: 'builtin' }), 'E_PLUGIN_PANEL', 'panel[0].kind');
    expectIssue(
      validateManifest(
        { ...base, permissions: ['tray.contribution', 'ai.chat', 'ui.push'], panel: [{ ...chatPanel[0], zone: 'pet' }] },
        { source: 'builtin' },
      ),
      'E_PLUGIN_PANEL', 'panel[0].zone',
    );
    // chat 也只有公共字段：带 command/submitLabel 视为未知字段。
    const chatExtra = validateManifest(
      { ...builtinManifest, panel: [{ ...chatPanel[0], command: 'listItems', submitLabel: '提交', fields: [] }] },
      { source: 'builtin' },
    );
    expectIssue(chatExtra, 'E_PLUGIN_PANEL', 'panel[0].command');
    expectIssue(chatExtra, 'E_PLUGIN_PANEL', 'panel[0].submitLabel');
    expectIssue(chatExtra, 'E_PLUGIN_PANEL', 'panel[0].fields');
  });

  it('非 builtin 声明任一内置专用权限都报 E_PLUGIN_PERMISSION；builtin 放行', () => {
    for (const permission of BUILTIN_ONLY_PERMISSIONS) {
      const manifest = { ...base, capabilities: [permission], permissions: [permission] };
      const thirdparty = validateManifest(manifest);
      expect(thirdparty.ok, permission).toBe(false);
      if (!thirdparty.ok) {
        const gate = thirdparty.issues.find((i) => i.code === 'E_PLUGIN_PERMISSION' && i.field === 'permissions');
        expect(gate?.message).toBe(`权限仅内置插件可用：${permission}`);
      }
      expect(validateManifest(manifest, { source: 'thirdparty' }).ok, permission).toBe(false);
      expect(validateManifest(manifest, { source: 'builtin' }).ok, permission).toBe(true);
    }
  });

  it('接受 list / form 面板，校验 command 引用、字段归一化与默认提交文案', () => {
    const result = validateManifest({
      ...base,
      contributions: commands,
      panel: [
        { id: 'focus', label: '专注', kind: 'list', zone: 'pet', order: 10, command: 'listItems' },
        {
          id: 'newtask', label: '新任务', kind: 'form', zone: 'settings', command: 'addItem', submitLabel: '创建',
          fields: [
            { key: 'title', label: '标题', type: 'text', required: true, maxLength: 60, placeholder: '比如：写完周报', help: '一句话' },
            { key: 'dueMin', label: '截止分钟', type: 'number', min: 1, max: 1440, step: 1 },
            { key: 'level', label: '级别', type: 'select', default: 'b', options: selectOptions },
            { key: 'startNow', label: '立即开始', type: 'boolean', default: true },
          ],
        },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [list, form] = result.value.panel ?? [];
    expect(list).toMatchObject({ id: 'focus', kind: 'list', zone: 'pet', order: 10, command: 'listItems' });
    expect(form).toMatchObject({ id: 'newtask', kind: 'form', zone: 'settings', command: 'addItem', submitLabel: '创建' });
    expect(form?.fields).toHaveLength(4);
    expect(form?.fields?.[0]).toEqual({
      key: 'title', label: '标题', type: 'text', required: true, maxLength: 60,
      placeholder: '比如：写完周报', help: '一句话',
    });
    expect(form?.fields?.[1]).toEqual({ key: 'dueMin', label: '截止分钟', type: 'number', min: 1, max: 1440, step: 1 });
    expect(form?.fields?.[2]?.options).toEqual(selectOptions);
    expect(form?.fields?.[3]).toEqual({ key: 'startNow', label: '立即开始', type: 'boolean', default: true });

    const defaults = formWith([{ key: 'startNow', label: '立即开始', type: 'boolean' }]);
    expect(defaults.ok).toBe(true);
    if (defaults.ok) expect(defaults.value.panel?.[0]?.submitLabel).toBe('提交');
    expect(formWith([{ key: 'f', label: 'F', type: 'text' }], { submitLabel: 'x'.repeat(16) }).ok).toBe(true);
  });

  it('拒绝 list/form 缺 command、引用未声明 command、main 区与多余字段', () => {
    const run = (panel: unknown, contributions: unknown = commands): Result =>
      validateManifest({ ...base, contributions, panel });

    expectIssue(run([{ id: 'focus', label: '专注', kind: 'list', zone: 'pet' }]), 'E_PLUGIN_PANEL', 'panel[0].command');
    expectIssue(
      run([{ id: 'focus', label: '专注', kind: 'list', zone: 'pet', command: 'nope' }]),
      'E_PLUGIN_PANEL', 'panel[0].command',
    );
    expectIssue(
      validateManifest({ ...base, panel: [{ id: 'focus', label: '专注', kind: 'list', zone: 'pet', command: 'listItems' }] }),
      'E_PLUGIN_PANEL', 'panel[0].command',
    );
    expectIssue(
      run([{ id: 'add', label: '添加', kind: 'form', zone: 'pet', command: 'nope', fields: [{ key: 'a', label: 'A', type: 'boolean' }] }]),
      'E_PLUGIN_PANEL', 'panel[0].command',
    );

    const formBody = { id: 'add', label: '添加', kind: 'form', zone: 'pet', command: 'addItem', fields: [{ key: 'a', label: 'A', type: 'boolean' }] };
    expectIssue(run([{ id: 'focus', label: '专注', kind: 'list', zone: 'main', command: 'listItems' }]), 'E_PLUGIN_PANEL', 'panel[0].zone');
    expectIssue(run([{ ...formBody, zone: 'main' }]), 'E_PLUGIN_PANEL', 'panel[0].zone');

    // list 不能带 fields/submitLabel；只有 form 才能带 fields。
    const listExtra = run([{ id: 'focus', label: '专注', kind: 'list', zone: 'pet', command: 'listItems', fields: [], submitLabel: '提交' }]);
    expectIssue(listExtra, 'E_PLUGIN_PANEL', 'panel[0].fields');
    expectIssue(listExtra, 'E_PLUGIN_PANEL', 'panel[0].submitLabel');
    expectIssue(run([{ id: 'about', label: '说明', kind: 'info', zone: 'pet', fields: [] }]), 'E_PLUGIN_PANEL', 'panel[0].fields');
  });

  it('拒绝 form 缺 fields、字段数量越界与非法 submitLabel', () => {
    const withFields = (fields: unknown, extra: Record<string, unknown> = {}): Result =>
      validateManifest({
        ...base, contributions: commands,
        panel: [{ id: 'add', label: '添加', kind: 'form', zone: 'pet', command: 'addItem', fields, ...extra }],
      });
    const oneField = [{ key: 'a', label: 'A', type: 'boolean' }];

    expectIssue(withFields(undefined), 'E_PLUGIN_PANEL', 'panel[0].fields');
    expectIssue(withFields('nope'), 'E_PLUGIN_PANEL', 'panel[0].fields');
    expectIssue(withFields([]), 'E_PLUGIN_PANEL', 'panel[0].fields');
    const nine = Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, label: `K${i}`, type: 'boolean' }));
    expectIssue(withFields(nine), 'E_PLUGIN_PANEL', 'panel[0].fields');
    expect(withFields(Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, label: `K${i}`, type: 'boolean' }))).ok).toBe(true);

    for (const submitLabel of ['', '   ', 5, 'x'.repeat(17)]) {
      expectIssue(withFields(oneField, { submitLabel }), 'E_PLUGIN_PANEL', 'panel[0].submitLabel');
    }
  });

  it('form 字段按类型校验默认值、范围、options 与禁用字段', () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['text default 超 maxLength', { type: 'text', maxLength: 5, default: '123456' }, 'panel[0].fields[0].default'],
      ['text 缺省 maxLength=80', { type: 'text', default: 'x'.repeat(81) }, 'panel[0].fields[0].default'],
      ['text default 非字符串', { type: 'text', default: 3 }, 'panel[0].fields[0].default'],
      ['text maxLength 为 0', { type: 'text', maxLength: 0 }, 'panel[0].fields[0].maxLength'],
      ['text maxLength 超 200', { type: 'text', maxLength: 201 }, 'panel[0].fields[0].maxLength'],
      ['text maxLength 非整数', { type: 'text', maxLength: 1.5 }, 'panel[0].fields[0].maxLength'],
      ['text 出现 number 字段 min', { type: 'text', min: 1 }, 'panel[0].fields[0].min'],
      ['number default 非有限数', { type: 'number', default: '5' }, 'panel[0].fields[0].default'],
      ['number default 为 Infinity', { type: 'number', default: Infinity }, 'panel[0].fields[0].default'],
      ['number min 非数字', { type: 'number', min: '1' }, 'panel[0].fields[0].min'],
      ['number min>max', { type: 'number', min: 5, max: 1 }, 'panel[0].fields[0].min'],
      ['number step<=0', { type: 'number', step: 0 }, 'panel[0].fields[0].step'],
      ['number default<min', { type: 'number', min: 3, default: 2 }, 'panel[0].fields[0].default'],
      ['number default>max', { type: 'number', max: 3, default: 4 }, 'panel[0].fields[0].default'],
      ['number 出现 select 字段 options', { type: 'number', options: selectOptions }, 'panel[0].fields[0].options'],
      ['select 缺 options', { type: 'select', default: 'a' }, 'panel[0].fields[0].options'],
      ['select 缺 default', { type: 'select', options: selectOptions }, 'panel[0].fields[0].default'],
      ['select default 非字符串', { type: 'select', default: 1, options: selectOptions }, 'panel[0].fields[0].default'],
      ['select default 不在 options', { type: 'select', default: 'c', options: selectOptions }, 'panel[0].fields[0].default'],
      ['select 选项少于 2', { type: 'select', default: 'a', options: [{ value: 'a', label: 'A' }] }, 'panel[0].fields[0].options'],
      ['select 选项多于 12', { type: 'select', default: 'v0', options: Array.from({ length: 13 }, (_, i) => ({ value: `v${i}`, label: `L${i}` })) }, 'panel[0].fields[0].options'],
      ['select value 重复', { type: 'select', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }] }, 'panel[0].fields[0].options[1].value'],
      ['select 选项 label 为空', { type: 'select', default: 'a', options: [{ value: 'a', label: ' ' }, { value: 'b', label: 'B' }] }, 'panel[0].fields[0].options[0].label'],
      ['select 选项含未知键', { type: 'select', default: 'a', options: [{ value: 'a', label: 'A', extra: 1 }, { value: 'b', label: 'B' }] }, 'panel[0].fields[0].options[0].extra'],
      ['select 出现 text 字段 maxLength', { type: 'select', default: 'a', maxLength: 5, options: selectOptions }, 'panel[0].fields[0].maxLength'],
      ['boolean default 非布尔', { type: 'boolean', default: 'yes' }, 'panel[0].fields[0].default'],
      ['boolean 出现 number 字段 min', { type: 'boolean', min: 0 }, 'panel[0].fields[0].min'],
      ['未知字段', { type: 'text', foo: 1 }, 'panel[0].fields[0].foo'],
      ['未知字段类型', { type: 'date' }, 'panel[0].fields[0].type'],
    ];
    for (const [name, field, at] of cases) {
      const r = formWith([{ key: 'f', label: '字段', ...field }]);
      expect(r.ok, name).toBe(false);
      if (!r.ok) {
        expect(r.issues.some((i) => i.code === 'E_PLUGIN_PANEL' && i.field === at), name).toBe(true);
      }
    }
  });

  it('form 字段校验 key/label/required/help/placeholder 与唯一 key', () => {
    const cases: Array<[string, unknown[], string]> = [
      ['key 非法', [{ key: 'Bad', label: '字段', type: 'text' }], 'panel[0].fields[0].key'],
      ['key 重复', [{ key: 'k', label: 'A', type: 'text' }, { key: 'k', label: 'B', type: 'boolean' }], 'panel[0].fields[1].key'],
      ['label 为空', [{ key: 'k', label: '  ', type: 'text' }], 'panel[0].fields[0].label'],
      ['label 过长', [{ key: 'k', label: 'x'.repeat(25), type: 'text' }], 'panel[0].fields[0].label'],
      ['help 过长', [{ key: 'k', label: 'K', type: 'text', help: 'x'.repeat(81) }], 'panel[0].fields[0].help'],
      ['placeholder 过长', [{ key: 'k', label: 'K', type: 'text', placeholder: 'x'.repeat(61) }], 'panel[0].fields[0].placeholder'],
      ['required 非布尔', [{ key: 'k', label: 'K', type: 'text', required: 'yes' }], 'panel[0].fields[0].required'],
      ['字段非对象', ['x'], 'panel[0].fields[0]'],
    ];
    for (const [name, fields, at] of cases) {
      const r = formWith(fields);
      expect(r.ok, name).toBe(false);
      if (!r.ok) {
        expect(r.issues.some((i) => i.code === 'E_PLUGIN_PANEL' && i.field === at), name).toBe(true);
      }
    }
    // 同时出现多个字段错误时逐条带路径。
    const many = formWith([{ key: 'a', label: '', type: 'text' }, { key: 'a', label: 'B', type: 'number', default: 'x' }]);
    expect(many.ok).toBe(false);
    if (!many.ok) {
      expect(many.issues.map((i) => i.field)).toEqual(expect.arrayContaining([
        'panel[0].fields[0].label', 'panel[0].fields[1].key', 'panel[0].fields[1].default',
      ]));
    }
  });

  it('校验 panel 结构：非数组、超过 4 页、重复 id、非法 order 与未知字段', () => {
    expectIssue(validateManifest({ ...base, panel: {} }), 'E_PLUGIN_PANEL', 'panel');
    const five = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, label: `P${i}`, kind: 'info', zone: 'pet' }));
    expectIssue(validateManifest({ ...base, panel: five }), 'E_PLUGIN_PANEL', 'panel');
    const dup = validateManifest({
      ...base,
      panel: [
        { id: 'about', label: '说明', kind: 'info', zone: 'pet' },
        { id: 'about', label: '说明 2', kind: 'info', zone: 'pet' },
      ],
    });
    expectIssue(dup, 'E_PLUGIN_PANEL', 'panel[1].id');
    expectIssue(
      validateManifest({ ...base, panel: [{ id: 'about', label: '说明', kind: 'info', zone: 'pet', order: 1000 }] }),
      'E_PLUGIN_PANEL', 'panel[0].order',
    );
    expectIssue(
      validateManifest({ ...base, panel: [{ id: 'about', label: '说明', kind: 'info', zone: 'pet', foo: 1 }] }),
      'E_PLUGIN_PANEL', 'panel[0].foo',
    );
    expectIssue(
      validateManifest({ ...base, panel: ['about'] }),
      'E_PLUGIN_PANEL', 'panel[0]',
    );
  });

  it('先校验 contributions 再校验 panel，command 引用已声明命令', () => {
    const ordered = validateManifest({
      ...base,
      contributions: { commands: [{ id: 'listItems', label: '读取清单' }], extra: true },
      panel: [{ id: 'focus', label: '专注', kind: 'list', zone: 'pet' }],
    });
    expect(ordered.ok).toBe(false);
    if (!ordered.ok) {
      expect(ordered.issues[0]?.code).toBe('E_PLUGIN_CONTRIBUTION');
      expect(ordered.issues.some((i) => i.code === 'E_PLUGIN_PANEL' && i.field === 'panel[0].command')).toBe(true);
    }
  });

  it('kind 缺省推断为 plugin，错误 kind 报 E_PLUGIN_KIND', () => {
    const ok = validateManifest(base);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.kind).toBe('plugin');
    const bad = validateManifest({ ...base, kind: 'pack' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.some((i) => i.code === 'E_PLUGIN_KIND')).toBe(true);
  });

  it('接受 tier/defaultEnabled，并拒绝非法档位', () => {
    const ok = validateManifest({ ...base, tier: 'opt-in', defaultEnabled: false });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.tier).toBe('opt-in');
      expect(ok.value.defaultEnabled).toBe(false);
    }
    const badTier = validateManifest({ ...base, tier: 'always' });
    expect(badTier.ok).toBe(false);
    if (!badTier.ok) expect(badTier.issues.some((i) => i.code === 'E_PLUGIN_TIER')).toBe(true);
    const badDefault = validateManifest({ ...base, defaultEnabled: 'yes' });
    expect(badDefault.ok).toBe(false);
    if (!badDefault.ok) expect(badDefault.issues.some((i) => i.code === 'E_PLUGIN_TIER')).toBe(true);
  });
});
