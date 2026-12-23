import { describe, expect, it, vi } from 'vitest';
import { CapabilityRegistry } from './registry.ts';

describe('CapabilityRegistry', () => {
  it('注册、读取、列出与按 provider 释放', () => {
    const reg = new CapabilityRegistry();
    const provider = { id: 'p1' };
    const sub = reg.register('render.overlay', provider, { version: 2 });
    expect(reg.get('render.overlay')).toBe(provider);
    expect(reg.list()).toEqual([{ name: 'render.overlay', providerId: 'p1', version: 2 }]);
    sub.dispose();
    expect(reg.has('render.overlay')).toBe(false);
  });

  it('重复注册同一能力被拒绝', () => {
    const reg = new CapabilityRegistry();
    reg.register('x', {});
    expect(() => reg.register('x', {})).toThrow(/已注册/);
  });

  it('replace 走 prepare → 切换 → 旧 provider dispose', async () => {
    const reg = new CapabilityRegistry();
    const order: string[] = [];
    const old = { id: 'old', dispose: () => order.push('old-dispose') };
    const next = {
      id: 'next',
      prepare: async () => { order.push('prepare'); },
      dispose: () => order.push('next-dispose'),
    };
    reg.register('sprite.provider', old);
    const result = await reg.replace('sprite.provider', next);
    expect(result.ok).toBe(true);
    expect(reg.get('sprite.provider')).toBe(next);
    expect(order).toEqual(['prepare', 'old-dispose']);
  });

  it('prepare 失败时保留旧 provider 并清理新 provider', async () => {
    const reg = new CapabilityRegistry();
    const old = { id: 'old', dispose: vi.fn() };
    const next = {
      id: 'next',
      prepare: async () => { throw new Error('坏帧'); },
      dispose: vi.fn(),
    };
    reg.register('sprite.provider', old);
    const result = await reg.replace('sprite.provider', next);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('坏帧');
    expect(reg.get('sprite.provider')).toBe(old);
    expect(old.dispose).not.toHaveBeenCalled();
    expect(next.dispose).toHaveBeenCalledTimes(1);
  });

  it('prepare 期间消费者仍读到旧 provider', async () => {
    const reg = new CapabilityRegistry();
    const old = { id: 'old' };
    let seenDuringPrepare: unknown = null;
    const next = {
      id: 'next',
      prepare: async () => {
        await Promise.resolve();
        seenDuringPrepare = reg.get('sprite.provider');
      },
    };
    reg.register('sprite.provider', old);
    await reg.replace('sprite.provider', next);
    expect(seenDuringPrepare).toBe(old);
  });

  it('替换未知能力失败', async () => {
    const reg = new CapabilityRegistry();
    const result = await reg.replace('nope', {});
    expect(result).toEqual({ ok: false, error: '未知能力 nope' });
  });

  it('disposeAll 释放全部能力', () => {
    const reg = new CapabilityRegistry();
    const a = { dispose: vi.fn() };
    const b = { dispose: vi.fn() };
    reg.register('a', a);
    reg.register('b', b);
    reg.disposeAll();
    expect(a.dispose).toHaveBeenCalledTimes(1);
    expect(b.dispose).toHaveBeenCalledTimes(1);
    expect(reg.list()).toEqual([]);
  });
});
