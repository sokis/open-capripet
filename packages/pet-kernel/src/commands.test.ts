import { describe, expect, it, vi } from 'vitest';
import { startPluginSandbox, type SandboxHost } from './sandbox.node.ts';

describe('宿主 → 插件命令通道 spike', () => {
  it('ctx.commands.on 注册后，宿主能拿到同步 JSON 返回值', async () => {
    const callbacks = new Map<string, (payload: unknown) => unknown>();
    const host: SandboxHost = {
      log: vi.fn(),
      commands: { on: (name, fn) => { callbacks.set(name, fn); } },
    };
    const result = await startPluginSandbox({
      id: 'command-demo', permissions: [], host,
      code: 'ctx.commands.on("sum", function (raw) { const p = JSON.parse(raw); return { sum: p.a + p.b, ok: true }; })',
    });
    expect(result.ok).toBe(true);
    expect(callbacks.get('sum')?.({ a: 2, b: 3 })).toEqual({ sum: 5, ok: true });
    result.sandbox?.dispose();
  });

  it('插件异常返回 undefined 并记录，不拿到宿主对象', async () => {
    const callbacks = new Map<string, (payload: unknown) => unknown>();
    const logs: string[] = [];
    const host: SandboxHost = {
      log: (message) => { logs.push(message); },
      commands: { on: (name, fn) => { callbacks.set(name, fn); } },
    };
    const result = await startPluginSandbox({
      id: 'command-error', permissions: [], host,
      code: 'ctx.commands.on("fail", function () { throw new Error("guest-failed") })',
    });
    expect(callbacks.get('fail')?.({})).toBeUndefined();
    expect(logs.some((line) => line.includes('guest-failed'))).toBe(true);
    result.sandbox?.dispose();
  });

  it('命令受 QuickJS deadline 中断，不会无限占用宿主', async () => {
    const callbacks = new Map<string, (payload: unknown) => unknown>();
    const fatal = vi.fn();
    const host: SandboxHost = {
      log: vi.fn(), commands: { on: (name, fn) => { callbacks.set(name, fn); } },
    };
    const result = await startPluginSandbox({
      id: 'command-timeout', permissions: [], host, callTimeoutMs: 50, onFatal: fatal,
      code: 'ctx.commands.on("hang", function () { while (true) {} })',
    });
    const started = Date.now();
    expect(callbacks.get('hang')?.({})).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(fatal).toHaveBeenCalled();
    result.sandbox?.dispose();
  });
});

describe('宿主 → 插件命令通道：返回值转换也受 deadline 约束', () => {
  it('返回值里的 guest getter 不能在 dump 阶段拖死宿主', async () => {
    const callbacks = new Map<string, (payload: unknown) => unknown>();
    const fatal = vi.fn();
    const host: SandboxHost = { log: vi.fn(), commands: { on: (name, fn) => { callbacks.set(name, fn); } } };
    const result = await startPluginSandbox({
      id: 'command-getter', permissions: [], host, callTimeoutMs: 50, onFatal: fatal,
      code: 'ctx.commands.on("slow", function () { return { get a() { var t = Date.now(); while (Date.now() - t < 400) {} return 1; } }; })',
    });
    const started = Date.now();
    const out = callbacks.get('slow')?.({});
    expect(out).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1200);
    expect(fatal).toHaveBeenCalled();
    result.sandbox?.dispose();
  });

  it('toJSON 里的死循环同样被中断；普通 JSON 返回值不受影响', async () => {
    const callbacks = new Map<string, (payload: unknown) => unknown>();
    const fatal = vi.fn();
    const host: SandboxHost = { log: vi.fn(), commands: { on: (name, fn) => { callbacks.set(name, fn); } } };
    const result = await startPluginSandbox({
      id: 'command-tojson', permissions: [], host, callTimeoutMs: 50, onFatal: fatal,
      code: 'ctx.commands.on("ok", function (raw) { const p = JSON.parse(raw); return { sum: p.a + p.b }; }); ctx.commands.on("slow", function () { return { toJSON: function () { var t = Date.now(); while (Date.now() - t < 400) {} return { a: 1 }; } }; });',
    });
    expect(callbacks.get('ok')?.({ a: 2, b: 3 })).toEqual({ sum: 5 });
    const started = Date.now();
    const out = callbacks.get('slow')?.({});
    expect(out).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1200);
    expect(fatal).toHaveBeenCalled();
    result.sandbox?.dispose();
  });
});
