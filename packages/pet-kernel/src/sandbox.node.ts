import type { QuickJSContext, QuickJSHandle, QuickJSRuntime, QuickJSWASMModule } from 'quickjs-emscripten';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten';
import quickjsVariant from '@jitl/quickjs-singlefile-cjs-release-sync';

export interface WeatherSnapshot {
  desc: string;
  temp: number | null;
  rain: boolean;
  snow: boolean;
  storm: boolean;
  wind: number | null;
}

export interface PluginTaskSnapshot {
  id: string;
  title: string;
  status: 'open' | 'done' | 'failed';
  dueAt: number | null;
}

export interface PluginTaskInput {
  title: string;
  dueMin?: number;
}

/** 宿主暴露给插件的命名空间；未授权的命名空间不会出现在沙箱里。 */
export interface TrayItemInput {
  id: string;
  label: string;
  enabled?: boolean;
  onClick?: () => void;
}

export interface SandboxHost {
  log(message: string): void;
  tray?: {
    addItem(item: TrayItemInput): void;
    removeItem(id: string): void;
    updateItem(id: string, patch: { label?: string; enabled?: boolean }): void;
  };
  pet?: { bubble(text: string, opts?: { tone?: string }): void };
  storage?: { get(key: string): string | null; set(key: string, value: string): void };
  settings?: {
    get(key: string): boolean | number | string | null;
    onChange(fn: () => void): void;
  };
  timer?: { after(ms: number, fn: () => void): number; clear(id: number): void };
  events?: { on(topic: string, fn: (payload: unknown) => void): void; emit(topic: string, payload?: unknown): void };
  /** 定向、同步、有界命令；与事件总线分离。 */
  commands?: { on(command: string, fn: (payload: unknown) => unknown): void };
  weather?: {
    current(): WeatherSnapshot | null;
    overlay?(kind: 'rain' | 'snow' | 'storm' | 'wind' | null, intensity?: 'light' | 'medium' | 'heavy'): void;
  };
  task?: {
    add(input: PluginTaskInput): string | null;
    list(): PluginTaskSnapshot[];
    complete(id: string): void;
    fail(id: string): void;
  };
  /** 内置插件专用：接收一条已序列化的遥测记录；write=false 表示只进环形快照。 */
  telemetrySink?: (record: unknown) => void;
  /** 内置插件专用：AI 驱动宠物（感知/移动/跟随/漫游/姿态/互动/事件）。 */
  petControl?: {
    query(): unknown;
    command(cmd: Record<string, unknown>): unknown;
    on(event: string, cb: (payload: unknown) => void): void;
  };
  /** 内置插件专用：宿主中介访问本机 AI（Ollama / pi agent）。 */
  ai?: {
    chat(params: unknown, cb: (result: unknown) => void): void;
    agent(params: unknown, cb: (result: unknown) => void): void;
    status(cb: (result: unknown) => void): void;
  };
  /** 内置插件专用：把结构化消息推给宿主 UI（M2.5 只开 chat 通道）。 */
  ui?: { push(msg: unknown): unknown };
  /** 内置插件专用：本机语音输出与识别状态。 */
  voice?: {
    speak(text: string): unknown;
    status(cb: (result: unknown) => void): void;
  };
}

export interface PluginSandboxOptions {
  id: string;
  code: string;
  permissions: string[];
  host: SandboxHost;
  /** 内置插件标记：仅影响 ctx.events 的 ACL（可发任意非 host 主题、可订全部 host 主题）。默认 false。 */
  builtin?: boolean;
  memoryLimitBytes?: number;
  callTimeoutMs?: number;
  onFatal?: (error: string) => void;
}

export interface PluginSandboxResult {
  ok: boolean;
  error?: string;
  sandbox?: PluginSandbox;
}

const DEFAULT_MEMORY = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT = 100;
import { installCapabilities, type GuestCallback } from './sandbox.capabilities.ts';

let modulePromise: Promise<QuickJSWASMModule> | null = null;

export function loadQuickJS(): Promise<QuickJSWASMModule> {
  if (!modulePromise) {
    modulePromise = newQuickJSWASMModuleFromVariant(quickjsVariant).catch((error) => {
      modulePromise = null;
      throw error;
    });
  }
  return modulePromise;
}

export class PluginSandbox {
  private readonly id: string;
  private readonly runtime: QuickJSRuntime;
  private readonly context: QuickJSContext;
  private readonly host: SandboxHost;
  private readonly timeoutMs: number;
  private readonly options: PluginSandboxOptions;
  private readonly guestHandles: QuickJSHandle[] = [];
  private readonly disposeCallbacks: GuestCallback[] = [];
  private cleanupHandle: QuickJSHandle | null = null;
  private deadline = Number.POSITIVE_INFINITY;
  private hitDeadline = false;
  private guestErrors = 0;
  private fatalNotified = false;
  private disposed = false;
  private disposing = false;

  private constructor(
    options: PluginSandboxOptions,
    runtime: QuickJSRuntime,
    context: QuickJSContext,
  ) {
    this.id = options.id;
    this.options = options;
    this.runtime = runtime;
    this.context = context;
    this.host = options.host;
    this.timeoutMs = options.callTimeoutMs ?? DEFAULT_TIMEOUT;
  }

  static async start(options: PluginSandboxOptions): Promise<PluginSandboxResult> {
    if (!options.code.trim()) return { ok: false, error: '插件代码为空' };
    let module: QuickJSWASMModule;
    try {
      module = await loadQuickJS();
    } catch (error) {
      return { ok: false, error: `沙箱初始化失败：${error instanceof Error ? error.message : String(error)}` };
    }
    const runtime = module.newRuntime();
    runtime.setMemoryLimit(options.memoryLimitBytes ?? DEFAULT_MEMORY);
    runtime.setMaxStackSize(512 * 1024);
    const context = runtime.newContext();
    const sandbox = new PluginSandbox(options, runtime, context);
    runtime.setInterruptHandler(() => {
      if (Date.now() > sandbox.deadline) {
        sandbox.hitDeadline = true;
        return true;
      }
      return false;
    });
    try {
      sandbox.activate();
      return { ok: true, sandbox };
    } catch (error) {
      const message = sandbox.normalizeError(error);
      // 超时/OOM 后 QuickJS runtime 处于不可恢复状态，dispose 可能把宿主拖住；
      // 这类 runtime 直接弃置，交给进程退出回收。
      const poisoned = /沙箱超时|内存/.test(message);
      if (!poisoned) {
        try { sandbox.dispose(); } catch { /* 激活失败时清理尽力而为 */ }
      }
      return { ok: false, error: message };
    }
  }

  dispose(): void {
    if (this.disposed || this.disposing) return;
    this.disposing = true;
    // 返回的 cleanup 最后登记，先执行；再按登记逆序执行 ctx.onDispose。
    if (this.cleanupHandle) {
      try { this.invokeGuest(this.cleanupHandle, 'cleanup'); } catch { /* 清理失败不阻断 */ }
      this.cleanupHandle = null;
    }
    for (const cb of [...this.disposeCallbacks].reverse()) {
      try { this.invokeGuest(cb.handle, cb.label); } catch { /* 同上 */ }
    }
    this.disposeCallbacks.length = 0;
    for (const handle of this.guestHandles) {
      try { handle.dispose(); } catch { /* 句柄可能已被运行时回收 */ }
    }
    this.guestHandles.length = 0;
    try {
      this.context.dispose();
    } catch (error) {
      this.host.log(`[plugin:${this.id}] context 释放失败：${this.errorLine(error)}`);
    }
    try {
      this.runtime.dispose();
    } catch (error) {
      this.host.log(`[plugin:${this.id}] runtime 释放失败：${this.errorLine(error)}`);
    }
    this.disposed = true;
    this.disposing = false;
  }

  private activate(): void {
    const root = this.context.newObject();
    this.defineHost(root);
    this.context.setProp(this.context.global, '__petCtx', root);
    root.dispose();

    const wrapper = `
      globalThis.__petError = null;
      globalThis.__petCleanup = null;
      (async () => {
        try {
          const ret = await (async function (ctx) {
            "use strict";
            ${this.options.code}
          })(globalThis.__petCtx);
          if (typeof ret === "function") globalThis.__petCleanup = ret;
        } catch (e) {
          globalThis.__petError = e && (e.name || e.message)
            ? String(e.name || "Error") + ": " + String(e.message || "")
            : String(e);
        }
      })();
    `;
    // eval 与错误文本读取都在同一个 deadline 内：恶意 getter 不能借 dump 阶段占住主线程。
    const activated = this.withDeadline(() => {
      const result = this.context.evalCode(wrapper);
      if (result.error) {
        try { return { ok: false, error: this.errorText(result.error) }; }
        finally { result.error.dispose(); }
      }
      result.value.dispose();
      return { ok: true, error: '' };
    });
    if (!activated.ok) throw new Error(activated.error);
    this.drainJobs();

    const errorHandle = this.context.getProp(this.context.global, '__petError');
    if (this.context.typeof(errorHandle) === 'string') {
      const message = this.context.getString(errorHandle);
      errorHandle.dispose();
      throw new Error(message);
    }
    errorHandle.dispose();

    const cleanup = this.context.getProp(this.context.global, '__petCleanup');
    if (this.context.typeof(cleanup) === 'function') {
      this.cleanupHandle = cleanup;
      this.guestHandles.push(cleanup);
    } else {
      cleanup.dispose();
    }
    this.context.setProp(this.context.global, '__petCtx', this.context.undefined);
  }

  private defineHost(root: QuickJSHandle): void {
    this.defineFn(root, 'log', (args) => { this.host.log(this.str(args[0])); });
    this.defineFn(root, 'onDispose', (args) => {
      const cb = this.takeCallback(args[0], 'onDispose');
      if (cb) this.disposeCallbacks.push(cb);
    });

    installCapabilities({
      context: this.context,
      root,
      host: this.host,
      perms: new Set(this.options.permissions),
      id: this.id,
      builtin: this.options.builtin === true,
      defineFn: (parent, name, impl) => this.defineFn(parent, name, impl),
      str: (handle) => this.str(handle),
      num: (handle, fallback) => this.num(handle, fallback),
      strProp: (obj, key) => this.strProp(obj, key),
      boolProp: (obj, key) => this.boolProp(obj, key),
      numProp: (obj, key) => this.numProp(obj, key),
      jsonHandle: (value) => this.jsonHandle(value),
      jsonStringify: (handle) => this.jsonStringify(handle),
      takeCallback: (handle, label) => this.takeCallback(handle, label),
      fnProp: (obj, key, label) => this.fnProp(obj, key, label),
    });
  }

  private defineFn(
    parent: QuickJSHandle,
    name: string,
    impl: (args: QuickJSHandle[]) => QuickJSHandle | void,
  ): void {
    const fn = this.context.newFunction(
      name,
      (...args: QuickJSHandle[]) => impl(args) ?? this.context.undefined,
    );
    this.context.setProp(parent, name, fn);
    fn.dispose();
  }

  private takeCallback(handle: QuickJSHandle | undefined, label: string): GuestCallback | null {
    if (!handle || this.context.typeof(handle) !== 'function') return null;
    const owned = handle.dup();
    this.guestHandles.push(owned);
    return { handle: owned, label, invoke: (text?: string) => this.invokeGuest(owned, label, text) };
  }

  private invokeGuest(fn: QuickJSHandle, label: string, argText?: string): unknown {
    if (this.disposed) return;
    const holder: { arg: QuickJSHandle | null } = { arg: null };
    try {
      // callFunction + 参数转换 + errorText + dump 全在同一个 deadline 内：
      // QuickJS dump 会跑 guest getter/toJSON，放到 deadline 外就能无限占用宿主主线程。
      const outcome = this.withDeadline(() => {
        const args = argText === undefined ? [] : [holder.arg = this.context.newString(argText)];
        const result = this.context.callFunction(fn, this.context.undefined, args);
        if (result.error) {
          let message = '未知错误';
          try { message = this.errorText(result.error); } catch { /* 超时/坏错误对象统一走 normalize */ }
          result.error.dispose();
          return { error: message, value: undefined as unknown };
        }
        try { return { error: undefined as string | undefined, value: this.context.dump(result.value) as unknown }; }
        finally { result.value.dispose(); }
      });
      if (this.hitDeadline) {
        this.fatal(`沙箱超时（${this.timeoutMs}ms）`);
        return;
      }
      if (outcome.error !== undefined) {
        const message = outcome.error;
        if (/interrupted|out of memory/i.test(message)) {
          this.fatal(this.normalizeError(new Error(message)));
          return;
        }
        this.guestErrors += 1;
        this.host.log(`[plugin:${this.id}] ${label} 回调异常：${message}`);
        if (this.guestErrors >= 3) this.fatal(`回调连续异常：${message}`);
        return;
      }
      this.guestErrors = 0;
      this.drainJobs();
      return outcome.value;
    } catch (error) {
      const message = this.normalizeError(error);
      this.host.log(`[plugin:${this.id}] ${label} 中断：${message}`);
      this.fatal(message);
    } finally {
      holder.arg?.dispose();
    }
  }

  private fatal(message: string): void {
    if (this.fatalNotified) return;
    this.fatalNotified = true;
    this.options.onFatal?.(message);
  }

  private drainJobs(): void {
    this.withDeadline(() => {
      for (let i = 0; i < 1000; i += 1) {
        const result = this.runtime.executePendingJobs();
        if (result.error) {
          const message = this.errorText(result.error);
          result.error.dispose();
          throw new Error(message);
        }
        if (!result.value) return;
      }
    });
  }

  private withDeadline<T>(fn: () => T): T {
    this.deadline = Date.now() + this.timeoutMs;
    try {
      return fn();
    } finally {
      this.deadline = Number.POSITIVE_INFINITY;
    }
  }

  private normalizeError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (this.hitDeadline || /interrupted/i.test(message)) return `沙箱超时（${this.timeoutMs}ms）`;
    if (/out of memory/i.test(message)) return '插件内存超限';
    return message;
  }

  private errorText(handle: QuickJSHandle): string {
    try {
      const dumped = this.context.dump(handle) as { name?: string; message?: string } | string;
      if (dumped && typeof dumped === 'object' && 'message' in dumped) {
        return `${dumped.name || 'Error'}: ${dumped.message || ''}`;
      }
      return String(dumped);
    } catch {
      return '未知错误';
    }
  }

  private errorLine(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private str(handle: QuickJSHandle | undefined): string {
    if (!handle) return '';
    return this.context.typeof(handle) === 'string' ? this.context.getString(handle) : '';
  }

  private num(handle: QuickJSHandle | undefined, fallback: number): number {
    if (!handle || this.context.typeof(handle) !== 'number') return fallback;
    const value = this.context.getNumber(handle);
    return Number.isFinite(value) ? value : fallback;
  }

  private strProp(obj: QuickJSHandle | undefined, key: string): string {
    if (!obj) return '';
    const handle = this.context.getProp(obj, key);
    const value = this.context.typeof(handle) === 'string' ? this.context.getString(handle) : '';
    handle.dispose();
    return value;
  }

  private boolProp(obj: QuickJSHandle | undefined, key: string): boolean | undefined {
    if (!obj) return undefined;
    const handle = this.context.getProp(obj, key);
    const value = this.context.typeof(handle) === 'boolean' ? this.context.dump(handle) === true : undefined;
    handle.dispose();
    return value;
  }

  private numProp(obj: QuickJSHandle | undefined, key: string): number | undefined {
    if (!obj) return undefined;
    const handle = this.context.getProp(obj, key);
    const value = this.context.typeof(handle) === 'number' ? this.context.getNumber(handle) : undefined;
    handle.dispose();
    return Number.isFinite(value) ? value : undefined;
  }

  /** 把 guest 的任意值转成 JSON 文本；失败返回 'null'。 */
  private jsonStringify(handle: QuickJSHandle | undefined): string {
    if (!handle) return 'null';
    const fn = this.context.evalCode('(function (v) { return JSON.stringify(v); })');
    if (fn.error) { fn.error.dispose(); return 'null'; }
    const out = this.context.callFunction(fn.value, this.context.undefined, handle);
    fn.value.dispose();
    if (out.error) { out.error.dispose(); return 'null'; }
    const text = this.context.typeof(out.value) === 'string' ? this.context.getString(out.value) : 'null';
    out.value.dispose();
    return text;
  }

  /** 把宿主返回的纯数据转成 guest 句柄；句柄所有权交给 runtime（与 tray.addItem 一致）。 */
  private jsonHandle(value: unknown): QuickJSHandle {
    let text: string;
    try { text = JSON.stringify(value ?? null); } catch { text = 'null'; }
    const result = this.context.evalCode(`(${text})`);
    if (result.error) {
      result.error.dispose();
      return this.context.undefined;
    }
    return result.value;
  }

  private fnProp(obj: QuickJSHandle | undefined, key: string, label: string): GuestCallback | null {
    if (!obj) return null;
    const handle = this.context.getProp(obj, key);
    const cb = this.takeCallback(handle, label);
    handle.dispose();
    return cb;
  }
}

export function startPluginSandbox(options: PluginSandboxOptions): Promise<PluginSandboxResult> {
  return PluginSandbox.start(options);
}
