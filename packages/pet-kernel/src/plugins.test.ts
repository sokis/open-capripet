import { describe, expect, it, vi } from 'vitest';
import { Kernel } from './kernel.ts';
import type { PluginDescriptor } from './types.ts';

const plugin = (overrides: Partial<PluginDescriptor> = {}): PluginDescriptor => ({
  id: 'demo-plugin',
  version: '1.0.0',
  apiVersion: 1,
  capabilities: ['render.overlay'],
  permissions: ['render.overlay'],
  setup: () => {},
  ...overrides,
});

describe('PluginHost', () => {
  it('激活、按权限注册能力、逆序释放', async () => {
    const kernel = new Kernel();
    const order: string[] = [];
    const result = await kernel.plugins.activate(plugin({
      id: 'overlay-a',
      setup: (ctx) => {
        ctx.onDispose(() => order.push('first'));
        ctx.kernel.capabilities.register('render.overlay', { id: 'overlay-a' });
        return () => order.push('second');
      },
    }));
    expect(result.ok).toBe(true);
    expect(kernel.plugins.isActive('overlay-a')).toBe(true);
    expect(kernel.capabilities.has('render.overlay')).toBe(true);
    await kernel.plugins.deactivate('overlay-a');
    expect(order).toEqual(['second', 'first']);
    expect(kernel.plugins.isActive('overlay-a')).toBe(false);
  });

  it('重复激活被拒绝', async () => {
    const kernel = new Kernel();
    await kernel.plugins.activate(plugin());
    const second = await kernel.plugins.activate(plugin());
    expect(second.ok).toBe(false);
    expect(second.error).toContain('已激活');
  });

  it('未知权限直接拒绝', async () => {
    const kernel = new Kernel();
    const result = await kernel.plugins.activate(plugin({ permissions: ['fs.write'] }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain('未知权限');
  });

  it('API 版本不匹配被拒绝', async () => {
    const kernel = new Kernel();
    const result = await kernel.plugins.activate(plugin({ apiVersion: 99 }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain('API');
  });

  it('setup 抛错时释放已登记资源且不激活', async () => {
    const kernel = new Kernel();
    const dispose = vi.fn();
    const result = await kernel.plugins.activate(plugin({
      setup: (ctx) => {
        ctx.onDispose(dispose);
        throw new Error('初始化失败');
      },
    }));
    expect(result.ok).toBe(false);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(kernel.plugins.isActive('demo-plugin')).toBe(false);
  });

  it('Kernel.dispose 释放插件与能力', async () => {
    const kernel = new Kernel();
    const dispose = vi.fn();
    await kernel.plugins.activate(plugin({ setup: () => dispose }));
    await kernel.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(kernel.capabilities.list()).toEqual([]);
  });

  it('只能注册自己声明且有权限的能力', async () => {
    const kernel = new Kernel();
    const r = await kernel.plugins.activate(plugin({
      id: 'scope-a',
      capabilities: ['render.overlay'],
      permissions: ['render.overlay'],
      setup: (ctx) => {
        ctx.kernel.capabilities.register('weather.visual', { id: 'x' });
      },
    }));
    expect(r.ok).toBe(false);
    expect(r.error).toContain('未声明能力 weather.visual');
  });

  it('声明能力但缺权限时拒绝激活', async () => {
    const kernel = new Kernel();
    const r = await kernel.plugins.activate(plugin({
      id: 'scope-b',
      capabilities: ['render.overlay'],
      permissions: [],
      setup: (ctx) => {
        ctx.kernel.capabilities.register('render.overlay', { id: 'x' });
      },
    }));
    expect(r.ok).toBe(false);
    expect(r.error).toContain('缺少能力 render.overlay 的权限');
  });

  it('插件无权销毁全局能力注册表', async () => {
    const kernel = new Kernel();
    const r = await kernel.plugins.activate(plugin({
      id: 'scope-c',
      setup: (ctx) => {
        ctx.kernel.capabilities.disposeAll();
      },
    }));
    expect(r.ok).toBe(false);
    expect(r.error).toContain('不得销毁');
  });
});
