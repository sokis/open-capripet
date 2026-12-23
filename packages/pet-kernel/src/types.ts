/** 微内核公共类型。内核不依赖 Electron/DOM/Node API，平台能力由宿主注入。 */

export const API_VERSION = 1;

export const KNOWN_PERMISSIONS = [
  'kernel.events',
  'sprite.provider',
  'render.overlay',
  'weather.visual',
  'plugin.sandbox',
] as const;

export interface Disposable {
  dispose(): void;
}

export type MaybeDisposable = void | Disposable | (() => void);

/** 能力提供方的统一契约：prepare 校验/加载，commit 由注册表同步切换，dispose 释放资源。 */
export interface CapabilityProvider {
  id?: string;
  prepare?(): void | Promise<void>;
  dispose?(): void;
}

export interface RegisterOptions {
  version?: number;
}

export interface CapabilityInfo {
  name: string;
  providerId: string | null;
  version: number;
}

export interface ReplaceResult {
  ok: boolean;
  error?: string;
}

export interface CapabilityApi {
  register<T extends CapabilityProvider>(name: string, provider: T, opts?: RegisterOptions): Disposable;
  get<T extends CapabilityProvider = CapabilityProvider>(name: string): T | undefined;
  has(name: string): boolean;
  list(): CapabilityInfo[];
  replace<T extends CapabilityProvider>(name: string, next: T): Promise<ReplaceResult>;
  disposeAll(): void;
}

export interface EventsApi {
  on(topic: string, fn: (payload: unknown) => void): Disposable;
  emit(topic: string, payload?: unknown): void;
}

export interface KernelLike {
  capabilities: CapabilityApi;
  events: EventsApi;
}

export interface PermissionSetLike {
  has(permission: string): boolean;
  list(): string[];
}

export interface PluginContext {
  id: string;
  kernel: KernelLike;
  permissions: PermissionSetLike;
  onDispose(fn: () => void): void;
  emit(topic: string, payload?: unknown): void;
}

export interface PluginDescriptor {
  id: string;
  version: string;
  apiVersion: number;
  capabilities: string[];
  permissions: string[];
  setup(ctx: PluginContext): MaybeDisposable | Promise<MaybeDisposable>;
}
