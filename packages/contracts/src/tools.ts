// tools.ts — Agent 工具清单的唯一真源。
// `packages/contracts/scripts/gen-tools.mjs` 把它生成到 `docs/agent/tools.json`；
// Agent 与 `pnpm pet:tool` 都读生成物，不直接解析本文件。
// 本期只读工具可执行；写入工具只定义（status: planned），执行层与服务确认流在下一期。

export type ToolMode = 'read' | 'write';
export type ToolStatus = 'active' | 'planned';
export type ToolAudience = 'agent' | 'plugin';

/** 参数类型。`json` 表示任意 JSON 值（写入工具用），只读 CLI 不会解析它。 */
export type ParamType = 'string' | 'number' | 'integer' | 'boolean' | 'json';

export interface ParamSpec {
  type: ParamType;
  description: string;
  default?: string | number | boolean;
  minimum?: number;
  maximum?: number;
  enum?: string[];
}

/** 参数或返回值的对象形状。只描述一层，够 Agent 生成调用即可。 */
export interface JsonSchema {
  type: 'object';
  properties: Record<string, ParamSpec>;
  required?: string[];
}

export interface ToolSpec {
  /** 稳定 id，如 "telemetry.tail"。 */
  id: string;
  title: string;
  mode: ToolMode;
  status: ToolStatus;
  audience: ToolAudience[];
  /** 插件权限，或 agent.<domain>.write；只读 CLI 工具为 null。 */
  permission: string | null;
  /** CLI 入口；planned 工具也写，但执行会返回 E_TOOL_PLANNED。 */
  cli?: string;
  params: JsonSchema;
  returns: JsonSchema;
  /** 副作用标签，如 state.write；只读工具不填。 */
  effects?: string[];
  confirmation?: 'none' | 'required';
  /** 写入类统一记 agent.tool 审计事件。 */
  auditEvent?: string;
}

export interface PluginApiSpec {
  /** 方法级 id，如 "tray.addItem"。 */
  id: string;
  permission: string;
  title: string;
  params: JsonSchema;
  returns: JsonSchema;
  /** 上限或节奏约束，来自 docs/plugins/authoring.md 与沙箱。 */
  limits?: string;
  errors?: string[];
  /** 仅内置插件可得（telemetry.sink），第三方声明也不出现在能力目录。 */
  builtinOnly?: boolean;
}

export interface AgentPermissionSpec {
  id: string;
  description: string;
}

/** 参数形状辅助：tools.ts 与 plugin-api.ts 共用，不对外承诺语义。 */
export const NO_PARAMS: JsonSchema = { type: 'object', properties: {} };

export const obj = (
  properties: Record<string, ParamSpec>,
  required?: string[],
): JsonSchema => (required ? { type: 'object', properties, required } : { type: 'object', properties });

const LINES = (max: number, def: number): ParamSpec => ({
  type: 'integer',
  description: '返回的最大记录条数',
  default: def,
  minimum: 1,
  maximum: max,
});

/**
 * Agent 可调用的宿主工具。
 * 排序规则：按 id 字典序；写入工具排在读工具后面由 status 字段表达，不依赖数组顺序。
 * 改动后必须跑 `pnpm tools:gen`，`pnpm tools:check` 会拦下未同步的清单。
 */
export const TOOLS: ToolSpec[] = [
  {
    id: 'app.info',
    title: '应用信息',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool app.info',
    params: NO_PARAMS,
    returns: obj({
      version: { type: 'string', description: '应用版本号' },
      productName: { type: 'string', description: '产品名（小羯桌宠）' },
      userData: { type: 'string', description: '数据目录路径（目录字符串，不含文件内容）' },
    }),
  },
  {
    id: 'logs.tail',
    title: '宿主日志尾部',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool logs.tail',
    params: obj(
      {
        lines: LINES(200, 50),
        filter: { type: 'string', description: '只返回包含该子串的行（区分大小写）' },
        raw: { type: 'boolean', description: '保留原始路径，关闭默认脱敏', default: false },
      },
    ),
    returns: obj({
      lines: { type: 'json', description: '日志行数组' },
      truncated: { type: 'boolean', description: '是否因行数或 1MB 上限被截断' },
    }),
  },
  {
    id: 'packs.list',
    title: '情境清单',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool packs.list',
    params: NO_PARAMS,
    returns: obj({
      builtin: { type: 'json', description: '随应用发布的包 id 数组' },
      user: { type: 'json', description: '用户目录 <userData>/packs 下的包 id 数组' },
    }),
  },
  {
    id: 'plugin.logs',
    title: '插件日志尾部',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool plugin.logs --id <pluginId>',
    params: obj(
      {
        id: { type: 'string', description: '插件 id' },
        lines: LINES(500, 50),
      },
      ['id'],
    ),
    returns: obj({
      id: { type: 'string', description: '插件 id' },
      lines: { type: 'json', description: '日志行数组' },
      truncated: { type: 'boolean', description: '是否因行数或 1MB 上限被截断' },
    }),
  },
  {
    id: 'plugins.list',
    title: '插件清单',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool plugins.list',
    params: NO_PARAMS,
    returns: obj({
      plugins: {
        type: 'json',
        description: '数组，元素 {id, name, version, enabled, builtin}',
      },
    }),
  },
  {
    id: 'state.get',
    title: '用户设置快照',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool state.get',
    params: NO_PARAMS,
    returns: obj({
      settings: { type: 'json', description: 'pet-state.json 的 settings 对象' },
      rev: { type: 'number', description: '状态修订号' },
    }),
  },
  {
    id: 'telemetry.config',
    title: '遥测配置',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool telemetry.config',
    params: NO_PARAMS,
    returns: obj({
      level: { type: 'string', description: 'off / minimal / normal / debug' },
      domains: { type: 'json', description: '每域档位覆盖' },
      focus: { type: 'json', description: '带 until 的临时聚焦域，或 null' },
      limits: { type: 'json', description: '文件与记录上限' },
      source: { type: 'string', description: 'file（读自配置文件）或 default（文件不存在）' },
    }),
  },
  {
    id: 'telemetry.tail',
    title: '遥测尾部',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool telemetry.tail --lines 100',
    params: obj({
      lines: LINES(500, 50),
      kind: { type: 'string', description: '按记录类型过滤', enum: ['metric', 'event'] },
    }),
    returns: obj({
      records: { type: 'json', description: '已解析的 JSONL 记录数组' },
      truncated: { type: 'boolean', description: '是否因行数或 1MB 上限被截断' },
    }),
  },
  // ── AI 驱动（M1）：一次性授权后由本机 socket 执行 ──
  {
    id: 'pet.query',
    title: '宠物感知快照',
    mode: 'read',
    status: 'active',
    audience: ['agent'],
    permission: null,
    cli: 'pet-tool pet.query',
    params: NO_PARAMS,
    returns: obj({
      pos: { type: 'json', description: '{x,y} 屏幕坐标' },
      state: { type: 'string', description: '当前动画状态' },
      display: { type: 'json', description: '所在屏幕 bounds 与 workArea' },
      cursor: { type: 'json', description: '光标坐标' },
      states: { type: 'json', description: '可播放动画状态（含已启用 DLC）' },
      actions: { type: 'json', description: '动作目录 {id,label,states}（含已启用 DLC）' },
    }),
  },
  {
    id: 'pet.say',
    title: '让宠物说话',
    mode: 'write',
    status: 'active',
    audience: ['agent'],
    permission: 'agent.pet.write',
    cli: 'pet-tool pet.say --text "…"',
    params: obj(
      {
        text: { type: 'string', description: '要说的话（1–2000 字符）' },
        tone: { type: 'string', description: '语气', enum: ['calm', 'curious', 'warn'] },
        panel: { type: 'boolean', description: '预留（M2 面板对话）；当前仍走气泡' },
      },
      ['text'],
    ),
    returns: obj({ ok: { type: 'boolean', description: '是否显示' } }),
    effects: ['pet.say'],
    confirmation: 'none',
    auditEvent: 'agent.tool',
  },
  {
    id: 'pet.move',
    title: '移动到目标',
    mode: 'write',
    status: 'active',
    audience: ['agent'],
    permission: 'agent.pet.write',
    cli: 'pet-tool pet.move --x 900 --y 300',
    params: obj(
      {
        x: { type: 'number', description: '目标 x（屏幕坐标）' },
        y: { type: 'number', description: '目标 y（屏幕坐标）' },
      },
      ['x', 'y'],
    ),
    returns: obj({ ok: { type: 'boolean', description: '是否受理' } }),
    effects: ['pet.move'],
    confirmation: 'none',
    auditEvent: 'agent.tool',
  },
  {
    id: 'pet.follow',
    title: '跟随模式',
    mode: 'write',
    status: 'active',
    audience: ['agent'],
    permission: 'agent.pet.write',
    cli: 'pet-tool pet.follow --target cursor [--off]',
    params: obj({
      target: { type: 'string', description: '目前只支持 cursor', enum: ['cursor'] },
      distance: { type: 'number', description: '保持距离（0–400 像素）' },
      on: { type: 'boolean', description: 'false 表示停止跟随', default: true },
    }),
    returns: obj({ ok: { type: 'boolean', description: '是否受理' } }),
    effects: ['pet.follow'],
    confirmation: 'none',
    auditEvent: 'agent.tool',
  },
  {
    id: 'pet.wander',
    title: '自主漫游开关',
    mode: 'write',
    status: 'active',
    audience: ['agent'],
    permission: 'agent.pet.write',
    cli: 'pet-tool pet.wander --intensity 0.6',
    params: obj({
      intensity: { type: 'number', description: '0（静止）到 1', minimum: 0, maximum: 1 },
      on: { type: 'boolean', description: 'false 表示停止自主漫游', default: true },
    }),
    returns: obj({ ok: { type: 'boolean', description: '是否受理' } }),
    effects: ['pet.wander'],
    confirmation: 'none',
    auditEvent: 'agent.tool',
  },
  {
    id: 'pet.pose',
    title: '播放状态',
    mode: 'write',
    status: 'active',
    audience: ['agent'],
    permission: 'agent.pet.write',
    cli: 'pet-tool pet.pose --state idle',
    params: obj({ state: { type: 'string', description: '包内状态 id' } }, ['state']),
    returns: obj({ ok: { type: 'boolean', description: '是否受理' } }),
    effects: ['pet.pose'],
    confirmation: 'none',
    auditEvent: 'agent.tool',
  },
  {
    id: 'pet.interact',
    title: '触发互动规则',
    mode: 'write',
    status: 'active',
    audience: ['agent'],
    permission: 'agent.pet.write',
    cli: 'pet-tool pet.interact --type click',
    params: obj({ type: { type: 'string', description: 'click / custom', enum: ['click', 'custom'] } }, ['type']),
    returns: obj({ ok: { type: 'boolean', description: '是否受理' } }),
    effects: ['pet.interact'],
    confirmation: 'none',
    auditEvent: 'agent.tool',
  },
  // ── 配置写入工具：M5 只定义，CLI 一律拒绝（E_TOOL_PLANNED） ──
  {
    id: 'pack.switch',
    title: '切换情境',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.pack.write',
    cli: 'pet-tool pack.switch --pack <id>',
    params: obj(
      {
        packId: { type: 'string', description: '目标包 id' },
        skinId: { type: 'string', description: '可选皮肤 id' },
      },
      ['packId'],
    ),
    returns: obj({ ok: { type: 'boolean', description: '是否切换成功' } }),
    effects: ['pack.switch'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
  {
    id: 'plugin.disable',
    title: '停用插件',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.plugin.write',
    cli: 'pet-tool plugin.disable --id <pluginId>',
    params: obj({ id: { type: 'string', description: '插件 id' } }, ['id']),
    returns: obj({ ok: { type: 'boolean', description: '是否停用成功' } }),
    effects: ['plugin.disable'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
  {
    id: 'plugin.enable',
    title: '启用插件',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.plugin.write',
    cli: 'pet-tool plugin.enable --id <pluginId>',
    params: obj({ id: { type: 'string', description: '插件 id' } }, ['id']),
    returns: obj({ ok: { type: 'boolean', description: '是否启用成功' } }),
    effects: ['plugin.enable'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
  {
    id: 'plugin.install',
    title: '安装插件',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.plugin.write',
    cli: 'pet-tool plugin.install --source <path>',
    params: obj(
      { source: { type: 'string', description: '插件目录或 zip 路径' } },
      ['source'],
    ),
    returns: obj({
      ok: { type: 'boolean', description: '是否安装成功' },
      id: { type: 'string', description: '安装后的插件 id' },
    }),
    effects: ['plugin.install'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
  {
    id: 'plugin.uninstall',
    title: '卸载插件',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.plugin.write',
    cli: 'pet-tool plugin.uninstall --id <pluginId>',
    params: obj({ id: { type: 'string', description: '插件 id' } }, ['id']),
    returns: obj({ ok: { type: 'boolean', description: '是否卸载成功' } }),
    effects: ['plugin.uninstall'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
  {
    id: 'settings.set',
    title: '修改用户设置',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.settings.write',
    cli: 'pet-tool settings.set --key <key> --value <json>',
    params: obj(
      {
        key: { type: 'string', description: 'settings 中的键名' },
        value: { type: 'json', description: '新值（JSON）' },
      },
      ['key', 'value'],
    ),
    returns: obj({ ok: { type: 'boolean', description: '是否写入成功' } }),
    effects: ['state.write'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
  {
    id: 'skin.swap',
    title: '切换皮肤',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.pack.write',
    cli: 'pet-tool skin.swap --id <skinId>',
    params: obj(
      { skinId: { type: 'string', description: '皮肤 id；空值表示基础皮肤' } },
      ['skinId'],
    ),
    returns: obj({ ok: { type: 'boolean', description: '是否切换成功' } }),
    effects: ['skin.swap'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
  {
    id: 'telemetry.config.set',
    title: '调整遥测强度',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.telemetry.write',
    cli: 'pet-tool telemetry.config.set --patch <json>',
    params: obj(
      { patch: { type: 'json', description: '部分配置，支持 level / domains / focus / limits' } },
      ['patch'],
    ),
    returns: obj({ ok: { type: 'boolean', description: '是否写入成功' } }),
    effects: ['telemetry.config.write'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
  {
    id: 'tray.command',
    title: '托盘命令',
    mode: 'write',
    status: 'planned',
    audience: ['agent'],
    permission: 'agent.tray.write',
    cli: 'pet-tool tray.command --command show',
    params: obj(
      {
        command: {
          type: 'string',
          description: '显示/隐藏/召回/切换/退出',
          enum: ['show', 'hide', 'recall', 'toggle', 'quit'],
        },
      },
      ['command'],
    ),
    returns: obj({ ok: { type: 'boolean', description: '是否执行成功' } }),
    effects: ['tray.command'],
    confirmation: 'required',
    auditEvent: 'agent.tool',
  },
];


/** Agent 写入工具的作用域；本期只定义，不签发令牌。 */
export const AGENT_PERMISSIONS: AgentPermissionSpec[] = [
  { id: 'agent.pet.write', description: '驱动宠物移动、跟随、漫游、姿态与互动（v1 唯一默认可开的作用域）' },
  { id: 'agent.settings.write', description: '修改用户设置（音量、提醒间隔等）' },
  { id: 'agent.telemetry.write', description: '调整遥测档位、域覆盖与临时聚焦' },
  { id: 'agent.pack.write', description: '切换情境与皮肤' },
  { id: 'agent.plugin.write', description: '安装、启用、停用、卸载插件' },
  { id: 'agent.tray.write', description: '控制宠物显隐、召回与退出' },
];

/** 清单文件版本。结构变更时递增，`gen-tools.mjs --check` 会拦住未同步的生成物。 */
export const TOOLS_MANIFEST_VERSION = 1;
