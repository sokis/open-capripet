import { EventBus } from './events.ts';
import { PluginHost } from './plugins.ts';
import { CapabilityRegistry } from './registry.ts';
import { API_VERSION, type KernelLike } from './types.ts';

export interface KernelOptions {
  apiVersion?: number;
  log?: (message: string) => void;
}

/** 微内核门面：能力注册表 + 事件总线 + 插件宿主。平台能力由宿主自行注入。 */
export class Kernel implements KernelLike {
  readonly events: EventBus;
  readonly capabilities: CapabilityRegistry;
  readonly plugins: PluginHost;
  private readonly log: (message: string) => void;

  constructor(opts: KernelOptions = {}) {
    this.log = opts.log || (() => {});
    this.events = new EventBus({ onError: (error) => this.log(`[kernel] 事件监听异常：${String(error)}`) });
    this.capabilities = new CapabilityRegistry({ log: this.log });
    this.plugins = new PluginHost(this, {
      apiVersion: opts.apiVersion ?? API_VERSION,
      log: this.log,
    });
  }

  async dispose(): Promise<void> {
    await this.plugins.deactivateAll();
    this.capabilities.disposeAll();
    this.events.clear();
  }
}
