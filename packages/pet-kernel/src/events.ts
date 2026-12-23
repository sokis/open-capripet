import type { Disposable, EventsApi } from './types.ts';

/** 最小事件总线：订阅返回 dispose；单个监听异常不会打断其他监听。 */
export class EventBus implements EventsApi {
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  private readonly onError: (error: unknown) => void;

  constructor(opts: { onError?: (error: unknown) => void } = {}) {
    this.onError = opts.onError || (() => {});
  }

  on(topic: string, fn: (payload: unknown) => void): Disposable {
    if (typeof topic !== 'string' || !topic) throw new Error('事件主题必须是非空字符串');
    if (typeof fn !== 'function') throw new Error('事件监听必须是函数');
    let set = this.listeners.get(topic);
    if (!set) {
      set = new Set();
      this.listeners.set(topic, set);
    }
    set.add(fn);
    return {
      dispose: () => {
        set?.delete(fn);
        if (set && set.size === 0) this.listeners.delete(topic);
      },
    };
  }

  emit(topic: string, payload?: unknown): void {
    const set = this.listeners.get(topic);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
