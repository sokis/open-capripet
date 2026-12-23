import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_ONLY_PERMISSIONS, CAPABILITY_CATALOG, KNOWN_PLUGIN_PERMISSIONS } from '@xpet/pet-plugin-sdk';
import { scaffoldPlugin } from './scaffold.ts';
import { inspectDirectory } from './inspect.ts';
import { PluginInstallError } from './errors.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pet-scaffold-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ALLOWED_TEMPLATES = ['hello', 'reminder', 'notes', 'events', 'panel'] as const;

describe('scaffoldPlugin', () => {
  it('生成可校验的插件', () => {
    const dir = join(tmp(), 'my-plugin');
    const r = scaffoldPlugin(dir, { name: '演示插件' });
    expect(r.id).toBe('my-plugin');
    expect(existsSync(join(dir, 'plugin.json'))).toBe(true);
    expect(existsSync(join(dir, 'main.js'))).toBe(true);
    expect(inspectDirectory(dir).manifest.name).toBe('演示插件');
  });

  it('reminder 模板带定时器权限', () => {
    const dir = join(tmp(), 'remind-me');
    scaffoldPlugin(dir, { template: 'reminder' });
    expect(inspectDirectory(dir).manifest.permissions).toEqual([
      'tray.contribution', 'notify.bubble', 'plugin.timer',
    ]);
    expect(readFileSync(join(dir, 'main.js'), 'utf8')).toContain('ctx.timer.after');
  });

  it('notes 模板带存储权限', () => {
    const dir = join(tmp(), 'notes-demo');
    scaffoldPlugin(dir, { template: 'notes' });
    expect(inspectDirectory(dir).manifest.permissions).toContain('plugin.storage');
    expect(readFileSync(join(dir, 'main.js'), 'utf8')).toContain('ctx.storage.set');
  });

  it('events 模板带事件权限', () => {
    const dir = join(tmp(), 'event-demo');
    scaffoldPlugin(dir, { template: 'events' });
    expect(inspectDirectory(dir).manifest.permissions).toContain('kernel.events');
    expect(readFileSync(join(dir, 'main.js'), 'utf8')).toContain('ctx.events.emit');
  });

  it('panel 模板声明 list+form 页面、命令与存储权限并通过静态校验', () => {
    const dir = join(tmp(), 'panel-demo');
    const r = scaffoldPlugin(dir, { template: 'panel' });
    expect(r.id).toBe('panel-demo');
    const inspected = inspectDirectory(dir);
    const m = inspected.manifest;

    // 第三方插件：只声明作者可用权限；capabilities 与 permissions 一致。
    expect(m.permissions).toEqual(['plugin.storage']);
    expect(m.capabilities).toEqual(['plugin.storage']);
    expect(m.permissions.every((p) => !(BUILTIN_ONLY_PERMISSIONS as readonly string[]).includes(p))).toBe(true);

    const panel = m.panel ?? [];
    expect(panel).toHaveLength(2);
    expect(panel[0]).toMatchObject({ id: 'items', label: '清单', kind: 'list', zone: 'pet', command: 'listItems' });
    expect(panel[1]).toMatchObject({
      id: 'add', label: '添加', kind: 'form', zone: 'pet', command: 'addItem', submitLabel: '添加',
    });
    expect(panel[0]).not.toHaveProperty('fields');
    const fields = panel[1]?.fields ?? [];
    expect(fields.map((f) => f.key)).toEqual(['title', 'important']);
    expect(fields[0]).toMatchObject({ type: 'text', required: true, maxLength: 60 });
    expect(fields[1]).toMatchObject({ type: 'boolean', default: false });

    // list/form 的 command 必须引用已声明 command；行操作也引用同一批 command。
    const commands = (m.contributions?.commands ?? []).map((c) => c.id);
    expect(commands).toEqual(['listItems', 'addItem', 'removeItem']);
    for (const page of panel) expect(commands).toContain(page.command);

    const code = readFileSync(join(dir, 'main.js'), 'utf8');
    expect(code).toContain('ctx.commands.on("listItems"');
    expect(code).toContain('ctx.commands.on("addItem"');
    expect(code).toContain('ctx.commands.on("removeItem"');
    expect(code).toContain('ctx.storage.get');
    expect(code).toContain('ctx.storage.set');
  });

  it('panel 模板的 main.js 可按命令协议读写清单', () => {
    const dir = join(tmp(), 'panel-run');
    scaffoldPlugin(dir, { template: 'panel' });
    const code = readFileSync(join(dir, 'main.js'), 'utf8');
    const store = new Map<string, string>();
    const handlers: Record<string, (raw: string) => unknown> = {};
    const mockCtx = {
      id: 'panel-run',
      storage: {
        get: (key: string) => store.get(key) ?? null,
        set: (key: string, value: string) => { store.set(key, value); },
      },
      commands: {
        on: (name: string, fn: (raw: string) => unknown) => { handlers[name] = fn; },
      },
    };
    // 模板代码应当是纯 JS：用最小 mock ctx 直接求值，验证返回对象符合 list/form 协议。
    new Function('ctx', code)(mockCtx);
    const call = (name: string, raw = '{}'): unknown => {
      const fn = handlers[name];
      if (!fn) throw new Error(`命令未注册：${name}`);
      return fn(raw);
    };
    expect(typeof handlers.listItems).toBe('function');
    expect(typeof handlers.addItem).toBe('function');
    expect(typeof handlers.removeItem).toBe('function');

    const empty = call('listItems') as Record<string, unknown>;
    expect(empty.ok).toBe(true);
    expect(empty.items).toEqual([]);
    expect(typeof empty.empty).toBe('string');
    expect(String(empty.empty).length).toBeLessThanOrEqual(120);

    expect((call('addItem', JSON.stringify({ title: '买牛奶', important: true })) as Record<string, unknown>).ok).toBe(true);
    expect((call('addItem', JSON.stringify({ title: '写周报' })) as Record<string, unknown>).ok).toBe(true);

    const listed = call('listItems') as { ok: boolean; summary: string; items: Array<Record<string, unknown>> };
    expect(listed.ok).toBe(true);
    expect(listed.items).toHaveLength(2);
    // 最新的在最前；每项带“删除”行操作（引用已声明 command，payload 普通对象）。
    expect(listed.items[0]).toMatchObject({ title: '写周报', badge: '待办' });
    expect(listed.items[1]).toMatchObject({ title: '买牛奶', badge: '待办' });
    expect(String(listed.items[1]?.meta)).toContain('重要');
    expect(String(listed.items[1]?.id).length).toBeLessThanOrEqual(64);
    const rowAction = (listed.items[0]?.actions as Array<Record<string, unknown>>)[0];
    expect(rowAction).toMatchObject({
      id: 'remove', label: '删除', command: 'removeItem', payload: { id: listed.items[0]?.id }, danger: true,
    });
    expect(String(rowAction?.confirm).length).toBeLessThanOrEqual(60);

    const removeId = listed.items[0]?.id;
    const removed = call('removeItem', JSON.stringify({ id: removeId })) as Record<string, unknown>;
    expect(removed.ok).toBe(true);
    expect((call('listItems') as { items: unknown[] }).items).toHaveLength(1);
    const gone = call('removeItem', JSON.stringify({ id: 'no-such-id' })) as Record<string, unknown>;
    expect(gone.ok).toBe(false);
    expect(typeof gone.error).toBe('string');

    const blank = call('addItem', JSON.stringify({ title: '   ' })) as Record<string, unknown>;
    expect(blank.ok).toBe(false);
    expect(typeof blank.error).toBe('string');
    expect((call('listItems') as { items: unknown[] }).items).toHaveLength(1);

    // 再次求值（插件重载）仍从 storage 读回清单。
    const handlers2: Record<string, (raw: string) => unknown> = {};
    new Function('ctx', code)({ ...mockCtx, commands: { on: (n: string, fn: (raw: string) => unknown) => { handlers2[n] = fn; } } });
    const listItems2 = handlers2.listItems;
    expect(listItems2).toBeTypeOf('function');
    expect((listItems2?.('{}') as { items: unknown[] }).items).toHaveLength(1);
  });

  it('panel 模板达到 20 条上限时提示先删除', () => {
    const dir = join(tmp(), 'panel-full');
    scaffoldPlugin(dir, { template: 'panel' });
    const code = readFileSync(join(dir, 'main.js'), 'utf8');
    const store = new Map<string, string>();
    const handlers: Record<string, (raw: string) => unknown> = {};
    const ctx = {
      id: 'panel-full',
      storage: {
        get: (key: string) => store.get(key) ?? null,
        set: (key: string, value: string) => { store.set(key, value); },
      },
      commands: { on: (name: string, fn: (raw: string) => unknown) => { handlers[name] = fn; } },
    };
    new Function('ctx', code)(ctx);
    const add = handlers.addItem;
    if (!add) throw new Error('addItem 未注册');
    for (let i = 0; i < 20; i += 1) {
      expect((add(JSON.stringify({ title: `条目 ${i}` })) as Record<string, unknown>).ok).toBe(true);
    }
    const full = add(JSON.stringify({ title: '第 21 条' })) as Record<string, unknown>;
    expect(full.ok).toBe(false);
    expect(String(full.error)).toContain('20');
    expect(String(full.error)).toContain('删除');
  });

  it('能力目录覆盖全部已知权限且模板合法', () => {
    expect(CAPABILITY_CATALOG.map((c) => c.permission)).toEqual(
      KNOWN_PLUGIN_PERMISSIONS.filter(
        (p) => !(BUILTIN_ONLY_PERMISSIONS as readonly string[]).includes(p),
      ),
    );
    for (const cap of CAPABILITY_CATALOG) {
      expect(ALLOWED_TEMPLATES).toContain(cap.template);
      expect(cap.example.length).toBeGreaterThan(0);
    }
  });

  it('所有模板生成后都能通过 inspectDirectory（默认第三方来源）', () => {
    const seen = new Set<string>();
    for (const template of ALLOWED_TEMPLATES) {
      const dir = join(tmp(), `tpl-${template}`);
      const r = scaffoldPlugin(dir, { template });
      const inspected = inspectDirectory(dir);
      expect(inspected.manifest.id).toBe(r.id);
      expect(inspected.files).toContain('plugin.json');
      expect(inspected.files).toContain('main.js');
      seen.add(template);
    }
    expect([...seen].sort()).toEqual([...ALLOWED_TEMPLATES].sort());
  });

  it('拒绝非空目录', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'x.txt'), 'x');
    try {
      scaffoldPlugin(dir);
      throw new Error('should not reach');
    } catch (e) {
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_PATH');
    }
  });
});
