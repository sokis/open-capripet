import type {
  CapabilityApi,
  CapabilityInfo,
  CapabilityProvider,
  Disposable,
  RegisterOptions,
  ReplaceResult,
} from './types.ts';

interface Entry<T extends CapabilityProvider = CapabilityProvider> {
  provider: T;
  version: number;
}

/**
 * 能力注册表。替换走 prepare → commit → dispose：
 * prepare 失败时旧 provider 原样保留，消费者永远看不到半初始化状态。
 */
export class CapabilityRegistry implements CapabilityApi {
  private readonly entries = new Map<string, Entry>();
  private readonly log: (message: string) => void;

  constructor(opts: { log?: (message: string) => void } = {}) {
    this.log = opts.log || (() => {});
  }

  register<T extends CapabilityProvider>(name: string, provider: T, opts: RegisterOptions = {}): Disposable {
    if (typeof name !== 'string' || !name) throw new Error('能力名必须是非空字符串');
    if (!provider || typeof provider !== 'object') throw new Error(`能力 ${name} 的提供方必须是对象`);
    if (this.entries.has(name)) throw new Error(`能力已注册：${name}`);
    this.entries.set(name, { provider, version: opts.version ?? 1 });
    return {
      dispose: () => {
        if (this.entries.get(name)?.provider === provider) this.entries.delete(name);
      },
    };
  }

  get<T extends CapabilityProvider = CapabilityProvider>(name: string): T | undefined {
    return this.entries.get(name)?.provider as T | undefined;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  list(): CapabilityInfo[] {
    return [...this.entries.entries()].map(([name, entry]) => ({
      name,
      providerId: entry.provider.id ?? null,
      version: entry.version,
    }));
  }

  async replace<T extends CapabilityProvider>(name: string, next: T): Promise<ReplaceResult> {
    const current = this.entries.get(name);
    if (!current) return { ok: false, error: `未知能力 ${name}` };
    if (!next || typeof next !== 'object') return { ok: false, error: `能力 ${name} 的新提供方必须是对象` };
    if (typeof next.prepare === 'function') {
      try {
        await next.prepare();
      } catch (error) {
        try {
          next.dispose?.();
        } catch (disposeError) {
          this.log(`[kernel] ${name} 新提供方清理失败：${String(disposeError)}`);
        }
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    this.entries.set(name, { provider: next, version: current.version });
    try {
      current.provider.dispose?.();
    } catch (error) {
      this.log(`[kernel] ${name} 旧提供方释放失败：${String(error)}`);
    }
    return { ok: true };
  }

  disposeAll(): void {
    for (const [name, entry] of [...this.entries.entries()].reverse()) {
      try {
        entry.provider.dispose?.();
      } catch (error) {
        this.log(`[kernel] ${name} 释放失败：${String(error)}`);
      }
      this.entries.delete(name);
    }
  }
}
