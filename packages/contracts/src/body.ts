// body.ts — Body Contract（载体—灵魂接口）的类型与字段注册表（B0.0）。
//
// 本文件是「身体」契约的单一类型真源：
//   - BodyCapability / BodyTool / BodyGuide / BodyResource：注册表记录的形状；
//   - BODY_FIELDS：§3.2 的字段注册表（digest / detail / internal 三级）。
// 运行时由 apps/desktop/runtime/src/body/ 的 host providers 生成初始能力快照；
// 这里不写任何能力清单（§4 只是 B0.0 的盘点基线，不是运行时真源）。
//
// 约定：
//   - read.digest 只引用 digest 级；read.detail 只引用 digest|detail 级（不得引用 internal）。
//   - 工具元数据（description / JSON Schema / risk / policy / canSession）的唯一真源仍是
//     apps/desktop/runtime/src/bot/tool-contracts.js；BodyTool 只声明「工具↔能力」关系。

export const BODY_GROUPS = ['pet', 'assistant', 'memory', 'workspace', 'platform'] as const;
export type BodyGroup = (typeof BODY_GROUPS)[number];

export const BODY_FIELD_LEVELS = ['digest', 'detail', 'internal'] as const;
export type BodyFieldLevel = (typeof BODY_FIELD_LEVELS)[number];

export const BODY_CAPABILITY_KINDS = ['agent', 'guide', 'both', 'not-applicable'] as const;
export type BodyCapabilityKind = (typeof BODY_CAPABILITY_KINDS)[number];

export const BODY_PROVIDER_KINDS = ['host', 'content', 'plugin'] as const;
export type BodyProviderKind = (typeof BODY_PROVIDER_KINDS)[number];

export const BODY_TOOL_KINDS = ['act', 'read'] as const;
export type BodyToolKind = (typeof BODY_TOOL_KINDS)[number];

/** 工具族（兼容提示）：与 companion/policy.js 的 TOOL_FAMILIES 等价；null = 只在 all。 */
export type BodyToolFamily = 'pet' | 'memory' | 'workspace' | 'assistant' | null;

/**
 * BodyPercept 的字段名（§3.2）。`read.digest` / `read.detail` 只能引用这里的名字；
 * 字段属于哪一级由 `BODY_FIELDS[name].level` 决定。
 */
export type BodyField =
  // digest：每轮进 sections.body 的小摘要
  | 'state'
  | 'stateForMs'
  | 'action'
  | 'drives'
  | 'warmth'
  | 'emotion'
  | 'scene'
  | 'weather'
  | 'attention'
  | 'extensions'
  | 'story'
  | 'settings'
  | 'pending'
  | 'threads'
  | 'actionCatalog'
  | 'pack'
  | 'env'
  // detail：pet_query / 按需展开
  | 'states'
  | 'actions'
  | 'pos'
  | 'size'
  | 'display'
  | 'cursor'
  | 'driving'
  | 'lastInteract'
  // internal：host 自用，永不进 prompt
  | 'at'
  | 'ageMs'
  | 'bootId'
  | 'capabilityFingerprint'
  | 'v';

export interface BodyFieldSpec {
  /** digest = 每轮进 sections.body；detail = pet_query；internal = 只给 host。 */
  level: BodyFieldLevel;
  /** 形状摘要（给文档 / 契约对照，不是 JSON Schema）。 */
  shape: string;
  /** 源 / 备注。 */
  source: string;
}

/**
 * §3.2 字段注册表（30 个字段：digest 17 / detail 8 / internal 5；B1 第一波新增 settings，B1 第三波新增 pack / env）。
 * 注意：drives 的 `annoyed` 来自 overstimSnapshot()，**没有** `overstim` 字段；
 * `story` 不带 `line`（原文不进 digest）；`pack` / `env` 缺 packHost 时为 null（不是空对象）。
 */
export const BODY_FIELDS: Record<BodyField, BodyFieldSpec> = {
  // ── digest ──
  state: { level: 'digest', shape: 'string', source: 'renderer report；现有 pet:state 值 + 新 report' },
  stateForMs: { level: 'digest', shape: 'ms（number）', source: 'renderer report：当前状态已持续时长' },
  action: { level: 'digest', shape: '{ id, label } | null', source: 'state.playingActionId + config（v0 不放 source/since）' },
  drives: {
    level: 'digest',
    shape: '{ boredom, patience, withdrawn, annoyed, refused }',
    source: 'drivesSnapshot() + overstimSnapshot() 并集（没有 overstim 字段）',
  },
  warmth: { level: 'digest', shape: '0..1', source: 'state.MEMORY.warmth' },
  emotion: { level: 'digest', shape: '{ key, label, valence, arousal, source }', source: 'brief.emotion；manual 在 brief.mood.manual' },
  scene: { level: 'digest', shape: '{ id, label, reason, confidence }', source: 'brief.scene*；manual 在 brief.manual' },
  weather: { level: 'digest', shape: '{ desc, temp, rain, snow }', source: 'brief.weather' },
  attention: { level: 'digest', shape: '{ quietUntil }', source: 'brief.attention' },
  extensions: { level: 'digest', shape: '{ enabled: [{ id, name }] }', source: 'packHost.extensionList() 过滤 enabled（缓存，别 1Hz 读盘）' },
  story: {
    level: 'digest',
    shape: '{ key, title, phase, index, total, available } | null',
    source: 'storyLibrary() progress/available + storySnapshot() 子集（不带 line）',
  },
  settings: {
    level: 'digest',
    shape: '{quiet,tempoPreset,autoScene,frontmostApp,notifications}',
    source: '主 settings（quiet / tempoPreset）+ assistant.brief().settings（autoScene / frontmostApp / notifications）；缺省按安全默认值',
  },
  pending: {
    level: 'digest',
    shape: '{cards,reminders,notes,pluginTasks}',
    source: 'brief.pending + data-api 计数 + 插件任务计数（只计数，不标题；pluginTasks 仅 open 且非 pack: 宿主任务）',
  },
  threads: { level: 'digest', shape: '{ open, due }', source: 'memory threads 计数' },
  actionCatalog: { level: 'digest', shape: '{ count }', source: 'packHost.actions()（具体 action id 由 capability resources / pet_query 返回）' },
  pack: {
    level: 'digest',
    shape: '{id,name,skin,language} | null',
    source: 'packHost.info()（packId / packName / skinId / language；缺 host 或 info → null）',
  },
  env: {
    level: 'digest',
    shape: '{active:[{id,name}],manual,disabled} | null',
    source: 'packHost.info()（activeEnvIds 命中的 envs + manualEnv / disabledEnvs；缺 host 或 info → null）',
  },
  // ── detail ──
  states: { level: 'detail', shape: 'string[]', source: 'pet_query（现有）' },
  actions: { level: 'detail', shape: '{ id, label, states }[]', source: 'pet_query（现有，含已启用 DLC）' },
  pos: { level: 'detail', shape: '{ x, y } | null', source: 'petDrive.query()' },
  size: { level: 'detail', shape: '{ w, h } | null', source: 'petDrive.query()' },
  display: { level: 'detail', shape: '{ id, bounds, workArea } | null', source: 'petDrive.query()' },
  cursor: { level: 'detail', shape: '{ x, y } | null', source: 'petDrive.query()' },
  driving: { level: 'detail', shape: '{ mode, status, at }', source: 'petDrive.query()' },
  lastInteract: { level: 'detail', shape: '{ kind, at } | null', source: 'petDrive.query()' },
  // ── internal（host 自用；永不进 prompt）──
  at: { level: 'internal', shape: 'ms', source: 'host 自用：快照时间' },
  ageMs: { level: 'internal', shape: 'ms', source: 'host 自用：新鲜度（>5000 视为 stale）' },
  bootId: { level: 'internal', shape: 'string', source: 'host 自用：renderer 代际（bootId 变 → 丢旧快照）' },
  capabilityFingerprint: { level: 'internal', shape: 'string', source: 'host 自用：能力指纹' },
  v: { level: 'internal', shape: '1', source: 'host 自用：BodyPercept 版本' },
};

/** 读字段级别；未注册字段返回 null。校验与测试共用。 */
export function bodyFieldLevel(name: string): BodyFieldLevel | null {
  return Object.prototype.hasOwnProperty.call(BODY_FIELDS, name)
    ? BODY_FIELDS[name as BodyField].level
    : null;
}

export interface BodyCapability {
  /** 点分稳定 id：pet.action / pet.drive / assistant.todo … */
  id: string;
  label: string;
  /** 搜索与摘要用：说明「能做什么、什么时候用」。 */
  summary: string;
  /** 别名 / 中文词 / 使用场景。 */
  keywords?: string[];
  /** 搜索 / 摘要域；与工具 family 是两个轴（一个 group 可含多个 family，反之亦然）。 */
  group: BodyGroup;
  /** 可用能力的用户执行方式：agent（我能直接做）/ guide（要你自己点，我带路）/ both；not-applicable 单列。 */
  kind: BodyCapabilityKind;
  provider: { kind: BodyProviderKind; id: string };
  /** 现有 feature 开关（pet.memory / pet.stories / assistant.rules …）。 */
  enabledBy?: string[];
  read?: { digest?: BodyField[]; detail?: BodyField[] };
  /** 该能力覆盖的所有 Bot 工具（读 + 写）。 */
  tools?: BodyTool[];
  /** 内容 / 插件动态资源：action / story / routine …（由 content/provider 注入）。 */
  resources?: BodyResource[];
  /** 明确不做的动作与理由（有 reason 必填）。 */
  notApplicable?: { action: string; reason: string }[];
  /** 用户视角：怎么用、能不能带我做一次（B0-β 落地）。 */
  guide?: BodyGuide;
  /** guide 未落地的原因 / 批次；与 guide 互斥。 */
  guidePending?: string;
}

export interface BodyGuide {
  /** 用户会怎么说：「怎么添加宠物」「换宠物」「宠物大小」。 */
  questions: string[];
  title: string;
  oneLiner: string;
  /** target = 面板 view/sub/selector。 */
  steps: { text: string; target?: string }[];
  deepLink?: { view: string; sub?: string };
  /** 只有用户能动手，agent 只带路。 */
  manualOnly?: boolean;
  /** host 可观测的完成条件（如 pet.size.changed / pack.count+1）。 */
  completion?: string;
}

export interface BodyTool {
  /** 必须已在 bot/tool-contracts 注册。 */
  tool: string;
  /** read = 只查询 / detail（如 pet_query / todo_list）。 */
  kind: BodyToolKind;
  /** 兼容提示；null = 只在 all。与 TOOL_FAMILIES 六族等价。 */
  family?: BodyToolFamily;
  /** act：等 renderer 真实回执。 */
  ack?: boolean;
  /** 覆盖：该工具永不允许「本会话允许」。 */
  canSession?: false;
}

/** 资源 kind 允许扩展（action / story / routine / skill …）。 */
export type BodyResourceKind = 'action' | 'story' | 'routine' | 'skill' | (string & {});

export interface BodyResource {
  id: string;
  kind: BodyResourceKind;
  label: string;
  keywords?: string[];
}
