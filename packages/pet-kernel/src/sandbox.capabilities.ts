// sandbox.capabilities.ts — 宿主能力到 ctx 命名空间的全部注入逻辑。
// 新增能力：在 sdk 的 capabilities.ts 加表项，在这里加一个 installer，再在宿主实现。
// 沙箱主文件只负责创建上下文与遍历调用，不再散落权限判断。
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { SandboxHost } from './sandbox.node.ts';

const EVENT_TOPIC = /^plugin\.[a-z0-9-]+(\.[a-z0-9-]+)*$/;
const HOST_EVENT_PREFIX = 'plugin.host.';
const HOST_TELEMETRY_TOPIC = 'plugin.host.telemetry';
const HOST_NOTE_TOPIC = 'plugin.host.note';
/** 宿主主题命名空间：`plugin.host` 根主题与 `plugin.host.*` 一并视为宿主主题（emit 一律拒）。 */
const isHostTopic = (topic: string): boolean => topic === 'plugin.host' || topic.startsWith(HOST_EVENT_PREFIX);
/** 公共完成事件（W4 星环预留）：第三方可发，不属于自己的命名空间。 */
const PUBLIC_COMMAND_DONE = 'plugin.command.done';
/** pet.on 允许订阅的行为事件（与总纲 L1 一致）。 */
const PET_EVENTS = new Set(['arrived', 'clicked', 'near-peer', 'display-change', 'interrupted']);

export interface GuestCallback {
  handle: QuickJSHandle;
  label: string;
  invoke: (text?: string) => unknown;
}

export interface CapabilityInstall {
  context: QuickJSContext;
  root: QuickJSHandle;
  host: SandboxHost;
  perms: Set<string>;
  /** 插件 id（用于事件 ACL 的 own namespace 判定）。 */
  id: string;
  /** 是否内置插件；缺省视为第三方（false）。 */
  builtin: boolean;
  defineFn(parent: QuickJSHandle, name: string, impl: (args: QuickJSHandle[]) => QuickJSHandle | void): void;
  str(handle?: QuickJSHandle): string;
  num(handle: QuickJSHandle | undefined, fallback: number): number;
  strProp(obj: QuickJSHandle | undefined, key: string): string;
  boolProp(obj: QuickJSHandle | undefined, key: string): boolean | undefined;
  numProp(obj: QuickJSHandle | undefined, key: string): number | undefined;
  jsonHandle(value: unknown): QuickJSHandle;
  jsonStringify(handle?: QuickJSHandle): string;
  takeCallback(handle: QuickJSHandle | undefined, label: string): GuestCallback | null;
  fnProp(obj: QuickJSHandle | undefined, key: string, label: string): GuestCallback | null;
}

function installTray(h: CapabilityInstall): void {
  if (!h.perms.has('tray.contribution') || !h.host.tray) return;
  const tray = h.host.tray;
  const obj = h.context.newObject();
  h.defineFn(obj, 'addItem', (args) => {
    const item = args[0];
    if (!item) return;
    const id = h.strProp(item, 'id');
    const label = h.strProp(item, 'label');
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || !label) return;
    const onClick = h.fnProp(item, 'onClick', 'tray.onClick');
    tray.addItem({
      id,
      label,
      enabled: h.boolProp(item, 'enabled'),
      onClick: onClick ? () => onClick.invoke() : undefined,
    });
    // 返回 { id } 供插件在清理回调里 removeItem；句柄所有权交给 runtime。
    const result = h.context.newObject();
    const idHandle = h.context.newString(id);
    h.context.setProp(result, 'id', idHandle);
    idHandle.dispose();
    return result;
  });
  h.defineFn(obj, 'removeItem', (args) => {
    const id = h.str(args[0]);
    if (id) tray.removeItem(id);
  });
  h.defineFn(obj, 'updateItem', (args) => {
    const id = h.str(args[0]);
    const patch = args[1];
    if (!id || !patch) return;
    const next: { label?: string; enabled?: boolean } = {};
    const label = h.strProp(patch, 'label');
    if (label) next.label = label;
    const enabled = h.boolProp(patch, 'enabled');
    if (enabled !== undefined) next.enabled = enabled;
    tray.updateItem(id, next);
  });
  h.context.setProp(h.root, 'tray', obj);
  obj.dispose();
}

function installPet(h: CapabilityInstall): void {
  const canBubble = h.perms.has('notify.bubble') && !!h.host.pet;
  const control = h.host.petControl && (h.perms.has('pet.control') || h.perms.has('pet.say'))
    ? h.host.petControl
    : null;
  const canSay = !!control && h.perms.has('pet.say');
  const canControl = !!control && h.perms.has('pet.control');
  if (!canBubble && !canSay && !canControl) return;
  const obj = h.context.newObject();
  if (canBubble) {
    const pet = h.host.pet!;
    h.defineFn(obj, 'bubble', (args) => {
      const text = h.str(args[0]).slice(0, 200);
      const tone = h.strProp(args[1], 'tone');
      if (text) pet.bubble(text, tone ? { tone } : undefined);
    });
  }
  if (canSay) {
    const host = control!;
    h.defineFn(obj, 'say', (args) => {
      const text = h.str(args[0]).slice(0, 2000);
      if (!text) return;
      return h.jsonHandle(host.command({
        type: 'say',
        text,
        tone: h.strProp(args[1], 'tone'),
        panel: h.boolProp(args[1], 'panel') === true,
      }));
    });
  }
  if (canControl) {
    const host = control!;
    h.defineFn(obj, 'query', () => h.jsonHandle(host.query()));
    h.defineFn(obj, 'move', (args) => h.jsonHandle(host.command({
      type: 'move', x: h.numProp(args[0], 'x'), y: h.numProp(args[0], 'y'),
    })));
    h.defineFn(obj, 'follow', (args) => h.jsonHandle(host.command({
      type: 'follow', target: h.strProp(args[0], 'target'),
      distance: h.numProp(args[0], 'distance'),
      on: h.boolProp(args[0], 'on'),
    })));
    h.defineFn(obj, 'wander', (args) => h.jsonHandle(host.command({
      type: 'wander', intensity: h.numProp(args[0], 'intensity'),
      on: h.boolProp(args[0], 'on'),
    })));
    h.defineFn(obj, 'pose', (args) => h.jsonHandle(host.command({
      type: 'pose', state: h.strProp(args[0], 'state'),
    })));
    h.defineFn(obj, 'interact', (args) => h.jsonHandle(host.command({
      type: 'interact', kind: h.strProp(args[0], 'type'),
    })));
    h.defineFn(obj, 'on', (args) => {
      const event = h.str(args[0]);
      if (!PET_EVENTS.has(event)) return;
      const cb = h.takeCallback(args[1], `pet:${event}`);
      if (!cb) return;
      host.on(event, (payload) => cb.invoke(JSON.stringify(payload ?? null)));
    });
  }
  h.context.setProp(h.root, 'pet', obj);
  obj.dispose();
}

function installAi(h: CapabilityInstall): void {
  if (!h.perms.has('ai.chat') || !h.host.ai) return;
  const ai = h.host.ai;
  const obj = h.context.newObject();
  const parse = (handle: QuickJSHandle | undefined): unknown => {
    try { return JSON.parse(h.jsonStringify(handle)); } catch { return null; }
  };
  h.defineFn(obj, 'chat', (args) => {
    const cb = h.takeCallback(args[1], 'ai:chat');
    if (!cb) return;
    ai.chat(parse(args[0]), (result) => cb.invoke(JSON.stringify(result ?? null)));
  });
  h.defineFn(obj, 'agent', (args) => {
    const cb = h.takeCallback(args[1], 'ai:agent');
    if (!cb) return;
    ai.agent(parse(args[0]), (result) => cb.invoke(JSON.stringify(result ?? null)));
  });
  h.defineFn(obj, 'status', (args) => {
    const cb = h.takeCallback(args[0], 'ai:status');
    if (!cb) return;
    ai.status((result) => cb.invoke(JSON.stringify(result ?? null)));
  });
  h.context.setProp(h.root, 'ai', obj);
  obj.dispose();
}

function installUi(h: CapabilityInstall): void {
  if (!h.perms.has('ui.push') || !h.host.ui) return;
  const ui = h.host.ui;
  const obj = h.context.newObject();
  h.defineFn(obj, 'push', (args) => {
    const text = h.jsonStringify(args[0]);
    if (text.length > 8192) return;
    let msg: unknown;
    try { msg = JSON.parse(text); } catch { return; }
    return h.jsonHandle(ui.push(msg));
  });
  h.context.setProp(h.root, 'ui', obj);
  obj.dispose();
}

function installVoice(h: CapabilityInstall): void {
  if (!h.perms.has('voice') || !h.host.voice) return;
  const voice = h.host.voice;
  const obj = h.context.newObject();
  h.defineFn(obj, 'speak', (args) => h.jsonHandle(voice.speak(h.str(args[0]))));
  h.defineFn(obj, 'status', (args) => {
    const cb = h.takeCallback(args[0], 'voice:status');
    if (!cb) return;
    voice.status((result) => cb.invoke(JSON.stringify(result ?? null)));
  });
  h.context.setProp(h.root, 'voice', obj);
  obj.dispose();
}

function installStorage(h: CapabilityInstall): void {
  if (!h.perms.has('plugin.storage') || !h.host.storage) return;
  const storage = h.host.storage;
  const obj = h.context.newObject();
  h.defineFn(obj, 'get', (args) => {
    const value = storage.get(h.str(args[0]));
    return value === null ? h.context.null : h.context.newString(value);
  });
  h.defineFn(obj, 'set', (args) => { storage.set(h.str(args[0]), h.str(args[1])); });
  h.context.setProp(h.root, 'storage', obj);
  obj.dispose();
}

function installSettings(h: CapabilityInstall): void {
  if (!h.perms.has('plugin.settings') || !h.host.settings) return;
  const settings = h.host.settings;
  const obj = h.context.newObject();
  h.defineFn(obj, 'get', (args) => {
    const value = settings.get(h.str(args[0]));
    if (value === null || value === undefined) return h.context.null;
    if (typeof value === 'boolean') return value ? h.context.true : h.context.false;
    if (typeof value === 'number') return h.context.newNumber(value);
    return h.context.newString(String(value));
  });
  h.defineFn(obj, 'onChange', (args) => {
    const cb = h.takeCallback(args[0], 'settings.onChange');
    if (cb) settings.onChange(() => cb.invoke());
  });
  h.context.setProp(h.root, 'settings', obj);
  obj.dispose();
}

function installTimer(h: CapabilityInstall): void {
  if (!h.perms.has('plugin.timer') || !h.host.timer) return;
  const timer = h.host.timer;
  const obj = h.context.newObject();
  h.defineFn(obj, 'after', (args) => {
    const ms = Math.max(1000, Math.min(24 * 60 * 60 * 1000, h.num(args[0], 1000)));
    const cb = h.takeCallback(args[1], 'timer.after');
    if (!cb) return;
    const id = timer.after(ms, () => cb.invoke());
    return h.context.newNumber(id);
  });
  h.defineFn(obj, 'clear', (args) => { timer.clear(h.num(args[0], -1)); });
  h.context.setProp(h.root, 'timer', obj);
  obj.dispose();
}

function installWeather(h: CapabilityInstall): void {
  const weather = h.host.weather;
  if (!weather || (!h.perms.has('weather.read') && !h.perms.has('weather.visual'))) return;
  const obj = h.context.newObject();
  if (h.perms.has('weather.read')) {
    h.defineFn(obj, 'current', () => {
      const snap = weather.current();
      if (!snap) return h.context.null;
      const out = h.context.newObject();
      const desc = h.context.newString(String(snap.desc || ''));
      h.context.setProp(out, 'desc', desc);
      desc.dispose();
      if (typeof snap.temp === 'number' && Number.isFinite(snap.temp)) {
        const temp = h.context.newNumber(snap.temp);
        h.context.setProp(out, 'temp', temp);
        temp.dispose();
      } else {
        h.context.setProp(out, 'temp', h.context.null);
      }
      h.context.setProp(out, 'rain', snap.rain ? h.context.true : h.context.false);
      h.context.setProp(out, 'snow', snap.snow ? h.context.true : h.context.false);
      h.context.setProp(out, 'storm', snap.storm ? h.context.true : h.context.false);
      if (typeof snap.wind === 'number' && Number.isFinite(snap.wind)) {
        const wind = h.context.newNumber(snap.wind);
        h.context.setProp(out, 'wind', wind);
        wind.dispose();
      } else {
        h.context.setProp(out, 'wind', h.context.null);
      }
      return out;
    });
  }
  if (h.perms.has('weather.visual')) {
    h.defineFn(obj, 'overlay', (args) => {
      const rawKind = h.str(args[0]);
      const kind = rawKind === 'rain' || rawKind === 'snow' || rawKind === 'storm' || rawKind === 'wind'
        ? rawKind : null;
      const level = h.str(args[1]);
      const intensity = level === 'light' || level === 'medium' || level === 'heavy'
        ? level : undefined;
      weather.overlay?.(kind, intensity);
    });
  }
  h.context.setProp(h.root, 'weather', obj);
  obj.dispose();
}

function installTelemetrySink(h: CapabilityInstall): void {
  if (!h.perms.has('telemetry.sink') || !h.host.telemetrySink) return;
  const sink = h.host.telemetrySink;
  const obj = h.context.newObject();
  h.defineFn(obj, 'sink', (args) => {
    const raw = h.str(args[0]);
    if (!raw || raw.length > 4096) return;
    const write = h.str(args[1]) !== 'ring';
    let rec: unknown;
    try { rec = JSON.parse(raw); } catch { return; }
    sink({ record: rec, write });
  });
  h.context.setProp(h.root, 'telemetry', obj);
  obj.dispose();
}

function installTask(h: CapabilityInstall): void {
  if (!h.perms.has('assistant.task') || !h.host.task) return;
  const task = h.host.task;
  const obj = h.context.newObject();
  h.defineFn(obj, 'add', (args) => {
    const input = args[0];
    if (!input) return h.context.undefined;
    const title = h.strProp(input, 'title').slice(0, 80);
    if (!title) return h.context.undefined;
    const dueHandle = h.context.getProp(input, 'dueMin');
    const dueMin = h.num(dueHandle, Number.NaN);
    dueHandle.dispose();
    const id = task.add({ title, dueMin: Number.isFinite(dueMin) ? dueMin : undefined });
    return id ? h.context.newString(id) : h.context.undefined;
  });
  h.defineFn(obj, 'list', () => {
    const list = task.list();
    const arr = h.context.newArray();
    list.forEach((item, index) => {
      const row = h.context.newObject();
      const id = h.context.newString(item.id);
      const title = h.context.newString(item.title);
      const status = h.context.newString(item.status);
      h.context.setProp(row, 'id', id);
      h.context.setProp(row, 'title', title);
      h.context.setProp(row, 'status', status);
      id.dispose();
      title.dispose();
      status.dispose();
      if (item.dueAt === null) {
        h.context.setProp(row, 'dueAt', h.context.null);
      } else {
        const due = h.context.newNumber(item.dueAt);
        h.context.setProp(row, 'dueAt', due);
        due.dispose();
      }
      h.context.setProp(arr, String(index), row);
      row.dispose();
    });
    return arr;
  });
  h.defineFn(obj, 'complete', (args) => {
    const id = h.str(args[0]);
    if (id) task.complete(id);
  });
  h.defineFn(obj, 'fail', (args) => {
    const id = h.str(args[0]);
    if (id) task.fail(id);
  });
  h.context.setProp(h.root, 'task', obj);
  obj.dispose();
}

function installCommands(h: CapabilityInstall): void {
  if (!h.host.commands) return;
  const commands = h.host.commands;
  const obj = h.context.newObject();
  h.defineFn(obj, 'on', (args) => {
    const command = h.str(args[0]);
    if (!/^[a-z][A-Za-z0-9_-]{0,47}$/.test(command)) return;
    const cb = h.takeCallback(args[1], `command:${command}`);
    if (cb) commands.on(command, (payload) => cb.invoke(JSON.stringify(payload ?? null)));
  });
  h.context.setProp(h.root, 'commands', obj);
  obj.dispose();
}

function installEvents(h: CapabilityInstall): void {
  const canEvents = h.perms.has('kernel.events');
  const canTelemetry = h.perms.has('telemetry.read');
  if ((!canEvents && !canTelemetry) || !h.host.events) return;
  const events = h.host.events;
  // 事件 ACL：宿主主题只能宿主发；第三方只能发自己的命名空间或公共 command.done。
  const ownPrefix = `plugin.${h.id}.`;
  const canEmit = (topic: string): boolean => {
    if (isHostTopic(topic)) return false;
    if (h.builtin) return true;
    return topic === `plugin.${h.id}` || topic.startsWith(ownPrefix) || topic === PUBLIC_COMMAND_DONE;
  };
  // 订阅 ACL：非宿主主题有 kernel.events 即可；宿主主题仅内置 / 专门权限白名单。
  const canSubscribe = (topic: string): boolean => {
    if (!isHostTopic(topic)) return canEvents;
    if (h.builtin) return true;
    if (topic === HOST_TELEMETRY_TOPIC) return canTelemetry;
    if (topic === HOST_NOTE_TOPIC) return canEvents;
    return false;
  };
  const obj = h.context.newObject();
  h.defineFn(obj, 'on', (args) => {
    const topic = h.str(args[0]);
    if (!EVENT_TOPIC.test(topic)) return;
    if (!canSubscribe(topic)) return;
    const cb = h.takeCallback(args[1], `event:${topic}`);
    if (!cb) return;
    events.on(topic, (payload) => cb.invoke(JSON.stringify(payload ?? null)));
  });
  h.defineFn(obj, 'emit', (args) => {
    if (!canEvents) return;
    const topic = h.str(args[0]);
    if (!EVENT_TOPIC.test(topic)) return;
    if (!canEmit(topic)) return;
    const payload = args[1] ? h.context.dump(args[1]) : undefined;
    events.emit(topic, payload);
  });
  h.context.setProp(h.root, 'events', obj);
  obj.dispose();
}

/** 安装顺序即 ctx 属性创建顺序；同命名空间的能力在同一 installer 内合并。 */
const INSTALLERS = [
  installTray,
  installPet,
  installAi,
  installUi,
  installVoice,
  installStorage,
  installSettings,
  installTimer,
  installWeather,
  installTelemetrySink,
  installTask,
  installCommands,
  installEvents,
];

export function installCapabilities(h: CapabilityInstall): void {
  for (const install of INSTALLERS) install(h);
}

export { EVENT_TOPIC, PET_EVENTS };
