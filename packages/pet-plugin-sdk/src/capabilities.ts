// capabilities.ts — 宿主能力的单一真源。
// 权限名、中文说明、内置专用标记、作者目录、ctx 命名空间与方法，都从这张表派生。
// 新增能力：先在这里加一行，再在沙箱/宿主各实现一处；测试会守住目录与权限的一致性。

export type PluginTemplateId = 'hello' | 'reminder' | 'notes' | 'events' | 'panel';

export interface CapabilitySpec {
  /** manifest.permissions 的取值，也是权限校验的唯一标识。 */
  permission: string;
  /** 面板与文档里的中文名。 */
  label: string;
  /** 一句话说明；内置专用会带上「内置插件专用」前缀。 */
  summary: string;
  /** ctx 上的命名空间（多个权限可共享，如 pet.control 与 pet.say）。 */
  namespace: string;
  /** ctx 命名空间下的方法名（文档与后续校验用）。 */
  methods: readonly string[];
  /** 宿主 SandboxHost 上的键名，沙箱注入时按它取实现。 */
  hostKey: string;
  /** 只对内置插件开放，不出现在作者能力目录。 */
  builtinOnly?: boolean;
  /** 作者目录的可复制示例（builtinOnly 不需要）。 */
  example?: string;
  template?: PluginTemplateId;
  sample?: string;
}

export const CAPABILITIES = [
  {
    permission: 'tray.contribution',
    label: '托盘贡献',
    summary: '向托盘菜单添加插件自己的功能项',
    namespace: 'tray',
    methods: ['addItem', 'removeItem', 'updateItem'],
    hostKey: 'tray',
    example: 'ctx.tray.addItem({\n  id: "go",\n  label: "点我",\n  onClick() { ctx.pet.bubble("你好"); },\n});',
    template: 'hello',
    sample: 'focus-timer',
  },
  {
    permission: 'notify.bubble',
    label: '宠物气泡',
    summary: '让宠物头顶冒出气泡提示',
    namespace: 'pet',
    methods: ['bubble'],
    hostKey: 'pet',
    example: 'ctx.pet.bubble("先喝口水", { tone: "calm" });',
    template: 'hello',
    sample: 'sticky-notes',
  },
  {
    permission: 'plugin.storage',
    label: '插件存储',
    summary: '保存插件自己的键值数据',
    namespace: 'storage',
    methods: ['get', 'set'],
    hostKey: 'storage',
    example: 'ctx.storage.set("next", "1");\nvar n = ctx.storage.get("next");',
    template: 'notes',
    sample: 'sticky-notes',
  },
  {
    permission: 'plugin.timer',
    label: '定时器',
    summary: '注册宿主定时器',
    namespace: 'timer',
    methods: ['after', 'clear'],
    hostKey: 'timer',
    example: 'ctx.timer.after(60 * 1000, function () {\n  ctx.pet.bubble("到点了");\n});',
    template: 'reminder',
    sample: 'water-reminder',
  },
  {
    permission: 'kernel.events',
    label: '插件事件',
    summary: '在自己的命名空间发送事件 / 订阅 plugin.*（宿主敏感主题需内置或专门权限）',
    namespace: 'events',
    methods: ['on', 'emit'],
    hostKey: 'events',
    example: 'ctx.events.emit("plugin.demo.ping");\nctx.events.on("plugin.demo.ping", function () {\n  ctx.pet.bubble("收到");\n});',
    template: 'events',
    sample: 'event-ping',
  },
  {
    permission: 'weather.read',
    label: '天气读取',
    summary: '读取当前天气快照（描述/温度/雨雪），不含位置与网络',
    namespace: 'weather',
    methods: ['current'],
    hostKey: 'weather',
    example: 'var w = ctx.weather.current();\nif (w) ctx.pet.bubble(w.desc + " " + w.temp + "°");',
    template: 'hello',
    sample: 'weather-greeter',
  },
  {
    permission: 'assistant.task',
    label: '插件任务',
    summary: '创建和管理插件任务，任务状态变化会发宿主事件',
    namespace: 'task',
    methods: ['add', 'list', 'complete', 'fail'],
    hostKey: 'task',
    example: 'var id = ctx.task.add({ title: "站起来走两步", dueMin: 30 });\nctx.task.complete(id);',
    template: 'hello',
    sample: 'task-demo',
  },
  {
    permission: 'weather.visual',
    label: '天气覆盖层',
    summary: '控制宠物窗口的天气覆盖层（雨/雪/雷暴/风与三档强度）',
    namespace: 'weather',
    methods: ['overlay'],
    hostKey: 'weather',
    example: 'ctx.weather.overlay("rain", "heavy");\nctx.weather.overlay(null);',
    template: 'hello',
    sample: '',
  },
  {
    permission: 'plugin.settings',
    label: '插件设置',
    summary: '读取插件自己的设置项，并订阅用户修改',
    namespace: 'settings',
    methods: ['get', 'onChange'],
    hostKey: 'settings',
    example: 'var interval = ctx.settings.get("interval");\nctx.settings.onChange(function () {\n  interval = ctx.settings.get("interval");\n});',
    template: 'hello',
    sample: 'settings-demo',
  },
  {
    permission: 'telemetry.read',
    label: '只读遥测',
    summary: '只读订阅运行时遥测（fps / 搬窗速率 / 残影探针），不能写回',
    namespace: 'events',
    methods: ['on'],
    hostKey: 'events',
    example: 'ctx.events.on("plugin.host.telemetry", function (t) {\n  ctx.log("fps=" + t.fps + " pos=" + t.pos);\n});',
    template: 'hello',
    sample: '',
  },
  {
    permission: 'telemetry.sink',
    label: '遥测落盘',
    summary: '内置插件专用：把结构化遥测交给宿主落盘/快照',
    namespace: 'telemetry',
    methods: ['sink'],
    hostKey: 'telemetrySink',
    builtinOnly: true,
  },
  {
    permission: 'pet.control',
    label: '宠物行为',
    summary: '内置插件专用：驱动宠物移动/跟随/漫游/姿态/互动，并读取位置与光标',
    namespace: 'pet',
    methods: ['query', 'move', 'follow', 'wander', 'pose', 'interact', 'on'],
    hostKey: 'petControl',
    builtinOnly: true,
  },
  {
    permission: 'pet.say',
    label: '宠物说话',
    summary: '内置插件专用：让宠物说话（气泡与面板，受宿主预算与打断规则约束）',
    namespace: 'pet',
    methods: ['say'],
    hostKey: 'petControl',
    builtinOnly: true,
  },
  {
    permission: 'ai.chat',
    label: '本机 AI',
    summary: '内置插件专用：经宿主访问本机 Ollama / pi agent',
    namespace: 'ai',
    methods: ['chat', 'agent', 'status'],
    hostKey: 'ai',
    builtinOnly: true,
  },
  {
    permission: 'ui.push',
    label: 'UI 推送',
    summary: '内置插件专用：把结构化消息推给宿主 UI（面板聊天等）',
    namespace: 'ui',
    methods: ['push'],
    hostKey: 'ui',
    builtinOnly: true,
  },
  {
    permission: 'voice',
    label: '本机语音',
    summary: '内置插件专用：本机语音输出（say）与语音识别状态',
    namespace: 'voice',
    methods: ['speak', 'status'],
    hostKey: 'voice',
    builtinOnly: true,
  },
] as const satisfies readonly CapabilitySpec[];

export type PluginPermission = (typeof CAPABILITIES)[number]['permission'];

export const KNOWN_PLUGIN_PERMISSIONS = CAPABILITIES.map((c: CapabilitySpec) => c.permission) as readonly PluginPermission[];

/** 只对内置插件开放、不出现在作者能力目录里的权限。 */
export const BUILTIN_ONLY_PERMISSIONS = CAPABILITIES
  .filter((c: CapabilitySpec) => c.builtinOnly)
  .map((c: CapabilitySpec) => c.permission) as readonly PluginPermission[];

export const PERMISSION_INFO = Object.fromEntries(
  CAPABILITIES.map((c: CapabilitySpec) => [c.permission, c.summary]),
) as Record<PluginPermission, string>;

export interface CapabilityInfo {
  permission: PluginPermission;
  label: string;
  summary: string;
  example: string;
  template: PluginTemplateId;
  sample: string;
}

/** 作者能力目录：面板「能做什么？」与作者文档共用；内置专用不在其中。 */
export const CAPABILITY_CATALOG: CapabilityInfo[] = CAPABILITIES
  .filter((c: CapabilitySpec) => !c.builtinOnly)
  .map((c: CapabilitySpec) => ({
    permission: c.permission as PluginPermission,
    label: c.label,
    summary: c.summary,
    example: c.example ?? '',
    template: c.template ?? 'hello',
    sample: c.sample ?? '',
  }));
