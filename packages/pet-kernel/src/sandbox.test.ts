import { describe, expect, it, vi } from 'vitest';
import { startPluginSandbox } from './sandbox.node.ts';
import type { SandboxHost } from './sandbox.node.ts';

const host = (overrides: Partial<SandboxHost> = {}): SandboxHost => ({
  log: vi.fn(),
  ...overrides,
});

describe('PluginSandbox', () => {
  it('执行代码并通过宿主 API 输出', async () => {
    const log = vi.fn();
    const r = await startPluginSandbox({
      id: 'demo', code: 'ctx.log("hello")', permissions: [], host: host({ log }),
    });
    expect(r.ok).toBe(true);
    expect(log).toHaveBeenCalledWith('hello');
    r.sandbox?.dispose();
  });

  it('未授予的命名空间不存在', async () => {
    const seen: string[] = [];
    const r = await startPluginSandbox({
      id: 'demo', code: 'ctx.log(typeof ctx.pet + "/" + typeof ctx.tray)',
      permissions: [], host: host({ log: (m) => seen.push(m) }),
    });
    expect(r.ok).toBe(true);
    expect(seen[0]).toBe('undefined/undefined');
    r.sandbox?.dispose();
  });

  it('托盘贡献的回调能跨 VM 进入插件', async () => {
    const bubbles: string[] = [];
    let clicked: (() => void) | undefined;
    const r = await startPluginSandbox({
      id: 'tray-demo',
      permissions: ['tray.contribution', 'notify.bubble'],
      code: `
        ctx.tray.addItem({ id: "go", label: "走", onClick() { ctx.pet.bubble("clicked") } })
      `,
      host: host({
        tray: {
          addItem: (item) => { clicked = item.onClick; },
          removeItem: vi.fn(),
          updateItem: vi.fn(),
        },
        pet: { bubble: (text) => bubbles.push(text) },
      }),
    });
    expect(r.ok).toBe(true);
    clicked?.();
    expect(bubbles).toEqual(['clicked']);
    r.sandbox?.dispose();
  });

  it('addItem 返回 id，可用于清理', async () => {
    const seen: string[] = [];
    let removed = '';
    const r = await startPluginSandbox({
      id: 'add-item-demo',
      permissions: ['tray.contribution'],
      code: `
        var item = ctx.tray.addItem({ id: "a", label: "A" });
        ctx.log(item.id);
        ctx.tray.removeItem(item.id);
      `,
      host: host({
        log: (m) => seen.push(m),
        tray: { addItem: () => {}, removeItem: (id) => { removed = id; }, updateItem: () => {} },
      }),
    });
    expect(r.ok).toBe(true);
    expect(seen).toEqual(['a']);
    expect(removed).toBe('a');
    r.sandbox?.dispose();
  });

  it('telemetry.read 只能订阅遥测主题且不能 emit', async () => {
    const topics: string[] = [];
    const emitted: string[] = [];
    const r = await startPluginSandbox({
      id: 'telemetry-demo',
      permissions: ['telemetry.read'],
      code: `
        ctx.events.on("plugin.host.telemetry", function () {});
        ctx.events.on("plugin.host.note", function () {});
        ctx.events.emit("plugin.host.telemetry", { fps: 1 });
      `,
      host: host({
        events: {
          on: (topic: string) => { topics.push(topic); },
          emit: (topic: string) => { emitted.push(topic); },
        } as never,
      }),
    });
    expect(r.ok).toBe(true);
    expect(topics).toEqual(['plugin.host.telemetry']);
    expect(emitted).toEqual([]);
    r.sandbox?.dispose();
  });

  it('定时器回调能跨 VM 进入插件', async () => {
    const bubbles: string[] = [];
    let fire: (() => void) | undefined;
    const r = await startPluginSandbox({
      id: 'timer-demo',
      permissions: ['plugin.timer', 'notify.bubble'],
      code: 'ctx.timer.after(1000, function () { ctx.pet.bubble("fired") })',
      host: host({
        timer: { after: (_ms, fn) => { fire = fn; return 1; }, clear: vi.fn() },
        pet: { bubble: (text) => bubbles.push(text) },
      }),
    });
    expect(r.ok).toBe(true);
    fire?.();
    expect(bubbles).toEqual(['fired']);
    r.sandbox?.dispose();
  });

  it('清理回调逆序执行', async () => {
    const order: string[] = [];
    const r = await startPluginSandbox({
      id: 'cleanup-demo', permissions: [], code: `
        ctx.onDispose(function () { ctx.log("first") });
        ctx.onDispose(function () { ctx.log("second") });
        return function () { ctx.log("returned") };
      `, host: host({ log: (m) => order.push(m) }),
    });
    expect(r.ok).toBe(true);
    r.sandbox?.dispose();
    expect(order).toEqual(['returned', 'second', 'first']);
  });

  it('死循环被超时中断且不激活', async () => {
    const r = await startPluginSandbox({
      id: 'spin', code: 'while (true) {}', permissions: [], host: host(), callTimeoutMs: 100,
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('沙箱超时');
  });

  it('内存炸弹被上限拦截', async () => {
    const r = await startPluginSandbox({
      id: 'bomb', code: 'var a = new Array(5000000).fill(7);',
      permissions: [], host: host(), memoryLimitBytes: 16 * 1024 * 1024, callTimeoutMs: 2000,
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('内存');
  });

  it('插件拿不到 Node 全局', async () => {
    const seen: string[] = [];
    const r = await startPluginSandbox({
      id: 'node-free', code: 'ctx.log(typeof require + "/" + typeof process + "/" + typeof Buffer)',
      permissions: [], host: host({ log: (m) => seen.push(m) }),
    });
    expect(r.ok).toBe(true);
    expect(seen[0]).toBe('undefined/undefined/undefined');
    r.sandbox?.dispose();
  });

  it('weather.read 返回宿主快照，未授权则不存在', async () => {
    const seen: string[] = [];
    const r = await startPluginSandbox({
      id: 'weather-demo',
      permissions: ['weather.read'],
      code: `
        var w = ctx.weather.current();
        ctx.log(w ? (w.desc + "/" + w.temp + "/" + w.rain + "/" + w.snow) : "null");
      `,
      host: host({
        log: (m) => seen.push(m),
        weather: { current: () => ({ desc: '小雨', temp: 26, rain: true, snow: false, storm: false, wind: 12 }) },
      }),
    });
    expect(r.ok).toBe(true);
    expect(seen).toEqual(['小雨/26/true/false']);
    r.sandbox?.dispose();

    const denied: string[] = [];
    const r2 = await startPluginSandbox({
      id: 'weather-denied', permissions: [], code: 'ctx.log(typeof ctx.weather)',
      host: host({ log: (m) => denied.push(m), weather: { current: () => null } }),
    });
    expect(r2.ok).toBe(true);
    expect(denied).toEqual(['undefined']);
    r2.sandbox?.dispose();
  });

  it('weather.visual 只接受白名单 kind/intensity', async () => {
    const calls: [string | null, string | undefined][] = [];
    const r = await startPluginSandbox({
      id: 'fx-demo',
      permissions: ['weather.visual'],
      code: `
        ctx.weather.overlay("rain", "heavy");
        ctx.weather.overlay("storm", "heavy");
        ctx.weather.overlay("wind", "medium");
        ctx.weather.overlay("fog", "crazy");
        ctx.weather.overlay(null);
        ctx.log(typeof ctx.weather.current);
      `,
      host: host({
        log: () => {},
        weather: {
          current: () => null,
          overlay: (kind, intensity) => calls.push([kind, intensity]),
        },
      }),
    });
    expect(r.ok).toBe(true);
    expect(calls).toEqual([
      ['rain', 'heavy'], ['storm', 'heavy'], ['wind', 'medium'],
      [null, undefined], [null, undefined],
    ]);
    r.sandbox?.dispose();
  });

  it('assistant.task 创建/列表/完成', async () => {
    const tasks: { id: string; title: string; status: 'open' | 'done' | 'failed'; dueAt: number | null }[] = [];
    const seen: string[] = [];
    const r = await startPluginSandbox({
      id: 'task-demo',
      permissions: ['assistant.task'],
      code: `
        var id = ctx.task.add({ title: "站起来", dueMin: 30 });
        var list = ctx.task.list();
        ctx.log(id + "/" + list[0].title + "/" + list[0].status);
        ctx.task.complete(id);
        ctx.log(ctx.task.list()[0].status);
      `,
      host: host({
        log: (m) => seen.push(m),
        task: {
          add: (input) => {
            const id = `t-${tasks.length + 1}`;
            tasks.push({ id, title: input.title, status: 'open', dueAt: null });
            return id;
          },
          list: () => tasks.map((t) => ({ ...t })),
          complete: (id) => { const t = tasks.find((x) => x.id === id); if (t) t.status = 'done'; },
          fail: (id) => { const t = tasks.find((x) => x.id === id); if (t) t.status = 'failed'; },
        },
      }),
    });
    expect(r.ok).toBe(true);
    expect(seen).toEqual(['t-1/站起来/open', 'done']);
    r.sandbox?.dispose();
  });

  it('设置按权限只读并可订阅变更', async () => {
    const values: Record<string, boolean | number | string> = {
      interval: '30', quiet: false, threshold: 50,
    };
    const seen: string[] = [];
    let fire: (() => void) | undefined;
    const r = await startPluginSandbox({
      id: 'settings-demo',
      permissions: ['plugin.settings'],
      code: `
        ctx.log(ctx.settings.get("interval") + "/" + ctx.settings.get("quiet") + "/" + ctx.settings.get("threshold"));
        ctx.log(typeof ctx.settings.set);
        ctx.settings.onChange(function () { ctx.log("changed:" + ctx.settings.get("interval")) });
      `,
      host: host({
        log: (m) => seen.push(m),
        settings: {
          get: (k) => values[k] ?? null,
          onChange: (fn) => { fire = fn; },
        },
      }),
    });
    expect(r.ok).toBe(true);
    expect(seen[0]).toBe('30/false/50');
    expect(seen[1]).toBe('undefined');
    values.interval = '10';
    fire?.();
    expect(seen).toContain('changed:10');
    r.sandbox?.dispose();
  });

  it('没有 plugin.settings 权限时 ctx.settings 不存在', async () => {
    const seen: string[] = [];
    const r = await startPluginSandbox({
      id: 'no-settings',
      permissions: [],
      code: 'ctx.log(typeof ctx.settings)',
      host: host({ log: (m) => seen.push(m) }),
    });
    expect(r.ok).toBe(true);
    expect(seen[0]).toBe('undefined');
    r.sandbox?.dispose();
  });

  it('存储与事件按权限开放', async () => {
    const data = new Map<string, string>();
    const emitted: unknown[] = [];
    const r = await startPluginSandbox({
      id: 'store-demo',
      permissions: ['plugin.storage', 'kernel.events'],
      code: `
        ctx.storage.set("k", "v");
        ctx.log(ctx.storage.get("k"));
        ctx.events.emit("plugin.store-demo.ping", { n: 1 });
      `,
      host: host({
        storage: { get: (k) => data.get(k) ?? null, set: (k, v) => data.set(k, v) },
        events: { on: vi.fn(), emit: (topic, payload) => emitted.push([topic, payload]) },
      }),
    });
    expect(r.ok).toBe(true);
    expect(data.get('k')).toBe('v');
    expect(emitted).toEqual([['plugin.store-demo.ping', { n: 1 }]]);
    r.sandbox?.dispose();
  });

  it('事件 ACL：第三方只能发自己的命名空间或 plugin.command.done，宿主/外部主题被拒', async () => {
    const emitted: string[] = [];
    const r = await startPluginSandbox({
      id: 'acl-demo',
      permissions: ['kernel.events'],
      code: `
        ctx.events.emit("plugin.acl-demo.ping", { n: 1 });
        ctx.events.emit("plugin.acl-demo.nested.deep");
        ctx.events.emit("plugin.command.done", { ok: true });
        ctx.events.emit("plugin.host.chat", { text: "leak" });
        ctx.events.emit("plugin.host.note", { text: "spoof" });
        ctx.events.emit("plugin.host.telemetry", { fps: 1 });
        ctx.events.emit("plugin.other.ping");
        ctx.events.emit("plugin.acl-demo-evil.ping");
      `,
      host: host({
        events: { on: vi.fn(), emit: (topic: string) => emitted.push(topic) },
      }),
    });
    expect(r.ok).toBe(true);
    expect(emitted).toEqual([
      'plugin.acl-demo.ping', 'plugin.acl-demo.nested.deep', 'plugin.command.done',
    ]);
    r.sandbox?.dispose();
  });

  it('事件 ACL：内置插件可发任意非 host 主题，仍不能发 plugin.host.*', async () => {
    const emitted: string[] = [];
    const r = await startPluginSandbox({
      id: 'builtin-demo',
      builtin: true,
      permissions: ['kernel.events'],
      code: `
        ctx.events.emit("plugin.builtin-demo.ping");
        ctx.events.emit("plugin.other.ping");
        ctx.events.emit("plugin.command.done");
        ctx.events.emit("plugin.host.chat");
        ctx.events.emit("plugin.host.telemetry");
      `,
      host: host({
        events: { on: vi.fn(), emit: (topic: string) => emitted.push(topic) },
      }),
    });
    expect(r.ok).toBe(true);
    expect(emitted).toEqual(['plugin.builtin-demo.ping', 'plugin.other.ping', 'plugin.command.done']);
    r.sandbox?.dispose();
  });

  it('事件 ACL：第三方 host 主题仅 note 白名单，chat/chat.clear/weather/telemetry 被拒', async () => {
    const topics: string[] = [];
    const r = await startPluginSandbox({
      id: 'sub-demo',
      permissions: ['kernel.events'],
      code: `
        ctx.events.on("plugin.host.chat", function () {});
        ctx.events.on("plugin.host.chat.clear", function () {});
        ctx.events.on("plugin.host.weather", function () {});
        ctx.events.on("plugin.host.telemetry", function () {});
        ctx.events.on("plugin.host.unknown", function () {});
        ctx.events.on("plugin.host.note", function () {});
        ctx.events.on("plugin.other.ping", function () {});
        ctx.events.on("plugin.sub-demo.x", function () {});
      `,
      host: host({
        events: { on: (topic: string) => { topics.push(topic); }, emit: vi.fn() },
      }),
    });
    expect(r.ok).toBe(true);
    expect(topics).toEqual(['plugin.host.note', 'plugin.other.ping', 'plugin.sub-demo.x']);
    r.sandbox?.dispose();
  });

  it('事件 ACL：内置插件可订阅全部 host 主题；无 kernel.events 仍无 events', async () => {
    const topics: string[] = [];
    const r = await startPluginSandbox({
      id: 'builtin-sub',
      builtin: true,
      permissions: ['kernel.events'],
      code: `
        ctx.events.on("plugin.host.chat", function () {});
        ctx.events.on("plugin.host.chat.clear", function () {});
        ctx.events.on("plugin.host.weather", function () {});
        ctx.events.on("plugin.host.telemetry", function () {});
        ctx.events.on("plugin.host.telemetry.config", function () {});
        ctx.events.on("plugin.host.note", function () {});
        ctx.events.on("plugin.host.anything", function () {});
      `,
      host: host({
        events: { on: (topic: string) => { topics.push(topic); }, emit: vi.fn() },
      }),
    });
    expect(r.ok).toBe(true);
    expect(topics).toEqual([
      'plugin.host.chat', 'plugin.host.chat.clear', 'plugin.host.weather', 'plugin.host.telemetry',
      'plugin.host.telemetry.config', 'plugin.host.note', 'plugin.host.anything',
    ]);
    r.sandbox?.dispose();

    const seen: string[] = [];
    const r2 = await startPluginSandbox({
      id: 'no-events',
      permissions: [],
      code: 'ctx.log(typeof ctx.events)',
      host: host({ log: (m: string) => seen.push(m), events: { on: vi.fn(), emit: vi.fn() } }),
    });
    expect(r2.ok).toBe(true);
    expect(seen).toEqual(['undefined']);
    r2.sandbox?.dispose();
  });

  it('事件 ACL：plugin.host 根主题与 plugin.host.* 同等视为宿主主题（emit 全拒；第三方不可订，内置可订）', async () => {
    const emitted: string[] = [];
    const topics: string[] = [];
    const eventsHost = () => host({
      events: {
        on: (topic: string) => { topics.push(topic); },
        emit: (topic: string) => { emitted.push(topic); },
      },
    });

    // 第三方：emit 根主题被拒；订阅根主题被拒（host 命名空间）。
    const third = await startPluginSandbox({
      id: 'root-demo',
      permissions: ['kernel.events'],
      code: `
        ctx.events.emit("plugin.host", { root: 1 });
        ctx.events.emit("plugin.host.chat", { nope: 1 });
        ctx.events.on("plugin.host", function () {});
        ctx.events.on("plugin.host.chat", function () {});
      `,
      host: eventsHost(),
    });
    expect(third.ok).toBe(true);
    expect(emitted).toEqual([]);
    expect(topics).toEqual([]);
    third.sandbox?.dispose();

    // 内置：emit 宿主根主题/子主题同样被拒（宿主主题只能宿主发）；订阅根主题/子主题允许。
    const builtin = await startPluginSandbox({
      id: 'root-builtin',
      builtin: true,
      permissions: ['kernel.events'],
      code: `
        ctx.events.emit("plugin.host", { root: 1 });
        ctx.events.emit("plugin.host.chat", { nope: 1 });
        ctx.events.emit("plugin.other.ping");
        ctx.events.on("plugin.host", function () {});
        ctx.events.on("plugin.host.chat", function () {});
      `,
      host: eventsHost(),
    });
    expect(builtin.ok).toBe(true);
    expect(emitted).toEqual(['plugin.other.ping']);
    expect(topics).toEqual(['plugin.host', 'plugin.host.chat']);
    builtin.sandbox?.dispose();
  });
});
