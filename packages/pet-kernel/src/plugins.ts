import { PermissionSet, unknownPermissions } from './permissions.ts';
import {
  API_VERSION,
  KNOWN_PERMISSIONS,
  type Disposable,
  type KernelLike,
  type MaybeDisposable,
  type PluginDescriptor,
} from './types.ts';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;

interface ActivePlugin {
  desc: PluginDescriptor;
  disposers: Array<() => void>;
}

export interface ActivateResult {
  ok: boolean;
  error?: string;
}

function toDisposer(value: MaybeDisposable): (() => void) | null {
  if (!value) return null;
  if (typeof value === 'function') return value;
  if (typeof value.dispose === 'function') {
    const disposable = value as Disposable;
    return () => disposable.dispose();
  }
  return null;
}

/** 插件宿主：描述符校验、权限授予、逆序释放。 */
export class PluginHost {
  private readonly kernel: KernelLike;
  private readonly apiVersion: number;
  private readonly knownPermissions: readonly string[];
  private readonly log: (message: string) => void;
  private readonly active = new Map<string, ActivePlugin>();

  constructor(
    kernel: KernelLike,
    opts: {
      apiVersion?: number;
      knownPermissions?: readonly string[];
      log?: (message: string) => void;
    } = {},
  ) {
    this.kernel = kernel;
    this.apiVersion = opts.apiVersion ?? API_VERSION;
    this.knownPermissions = opts.knownPermissions ?? KNOWN_PERMISSIONS;
    this.log = opts.log || (() => {});
  }

  isActive(id: string): boolean {
    return this.active.has(id);
  }

  list(): string[] {
    return [...this.active.keys()];
  }

  async activate(desc: PluginDescriptor): Promise<ActivateResult> {
    if (!desc || typeof desc !== 'object') return { ok: false, error: '插件描述必须是对象' };
    if (typeof desc.id !== 'string' || !ID_PATTERN.test(desc.id)) {
      return { ok: false, error: `插件 id 非法：${String(desc.id)}` };
    }
    if (typeof desc.version !== 'string' || !desc.version) {
      return { ok: false, error: `插件 ${desc.id} 缺少 version` };
    }
    if (desc.apiVersion !== this.apiVersion) {
      return { ok: false, error: `插件 ${desc.id} 需要 API ${desc.apiVersion}，内核为 ${this.apiVersion}` };
    }
    if (!Array.isArray(desc.capabilities) || desc.capabilities.some((c) => typeof c !== 'string')) {
      return { ok: false, error: `插件 ${desc.id} 的 capabilities 必须是字符串数组` };
    }
    const permissions = Array.isArray(desc.permissions) ? desc.permissions : [];
    if (permissions.some((p) => typeof p !== 'string')) {
      return { ok: false, error: `插件 ${desc.id} 的 permissions 必须是字符串数组` };
    }
    const unknown = unknownPermissions(permissions, this.knownPermissions);
    if (unknown.length) {
      return { ok: false, error: `插件 ${desc.id} 声明了未知权限：${unknown.join(', ')}` };
    }
    if (typeof desc.setup !== 'function') {
      return { ok: false, error: `插件 ${desc.id} 缺少 setup` };
    }
    if (this.active.has(desc.id)) {
      return { ok: false, error: `插件已激活：${desc.id}` };
    }

    const granted = new PermissionSet(permissions);
    const declaredCapabilities = desc.capabilities;
    const assertCapability = (name: string) => {
      if (!declaredCapabilities.includes(name)) {
        throw new Error(`插件 ${desc.id} 未声明能力 ${name}`);
      }
      if (!granted.has(name)) {
        throw new Error(`插件 ${desc.id} 缺少能力 ${name} 的权限`);
      }
    };
    const scopedKernel: KernelLike = {
      events: this.kernel.events,
      capabilities: {
        register: (name, provider, opts) => {
          assertCapability(name);
          return this.kernel.capabilities.register(name, provider, opts);
        },
        replace: (name, next) => {
          assertCapability(name);
          return this.kernel.capabilities.replace(name, next);
        },
        get: (name) => this.kernel.capabilities.get(name),
        has: (name) => this.kernel.capabilities.has(name),
        list: () => this.kernel.capabilities.list(),
        disposeAll: () => {
          throw new Error(`插件 ${desc.id} 不得销毁全局能力注册表`);
        },
      },
    };
    const disposers: Array<() => void> = [];
    const ctx = {
      id: desc.id,
      kernel: scopedKernel,
      permissions: granted,
      onDispose: (fn: () => void) => {
        if (typeof fn === 'function') disposers.push(fn);
      },
      emit: (topic: string, payload?: unknown) => this.kernel.events.emit(topic, payload),
    };

    try {
      const ret = await desc.setup(ctx);
      const disposer = toDisposer(ret);
      if (disposer) disposers.push(disposer);
    } catch (error) {
      this.runDisposers(desc.id, disposers);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }

    this.active.set(desc.id, { desc, disposers });
    return { ok: true };
  }

  async deactivate(id: string): Promise<boolean> {
    const entry = this.active.get(id);
    if (!entry) return false;
    this.active.delete(id);
    this.runDisposers(id, entry.disposers);
    return true;
  }

  async deactivateAll(): Promise<void> {
    for (const id of [...this.active.keys()].reverse()) {
      await this.deactivate(id);
    }
  }

  private runDisposers(id: string, disposers: Array<() => void>): void {
    for (const fn of [...disposers].reverse()) {
      try {
        fn();
      } catch (error) {
        this.log(`[kernel] 插件 ${id} 清理失败：${String(error)}`);
      }
    }
    disposers.length = 0;
  }
}
