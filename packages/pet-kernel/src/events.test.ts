import { describe, expect, it } from 'vitest';
import { EventBus } from './events.ts';

describe('EventBus', () => {
  it('订阅、触发与释放', () => {
    const bus = new EventBus();
    const seen: unknown[] = [];
    const sub = bus.on('tick', (p) => seen.push(p));
    bus.emit('tick', 1);
    sub.dispose();
    bus.emit('tick', 2);
    expect(seen).toEqual([1]);
  });

  it('单个监听抛错不影响其他监听，并上报 onError', () => {
    const errors: unknown[] = [];
    const bus = new EventBus({ onError: (e) => errors.push(e) });
    const seen: string[] = [];
    bus.on('t', () => { throw new Error('boom'); });
    bus.on('t', () => seen.push('ok'));
    bus.emit('t');
    expect(seen).toEqual(['ok']);
    expect(errors).toHaveLength(1);
  });

  it('clear 清空所有订阅', () => {
    const bus = new EventBus();
    let n = 0;
    bus.on('a', () => { n += 1; });
    bus.clear();
    bus.emit('a');
    expect(n).toBe(0);
  });
});
