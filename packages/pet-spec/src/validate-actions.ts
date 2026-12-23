// validate-actions.ts — 包级 actions.json 校验。
// 目录是纯数据（S5 贡献点形状）：动作、可播放状态、冷却、打断与可选台词。
// 未知字段一律拒绝，避免作者以为写了什么、运行时却忽略。
import { issue, type Issue, type Validation } from './errors.ts';
import { isObject } from './guards.ts';

export const ACTIONS_SPEC_VERSION = 1;
export const MAX_ACTIONS = 64;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TAGS = new Set(['click', 'idle', 'notice', 'interaction', 'ring']);
/** 意图词表是行为体系的公共语法；内容只能组合，不能自造新词。 */
export const INTENTS = new Set([
  'rest', 'seek', 'play', 'comfort', 'react_weather', 'nudge', 'avoid', 'refuse', 'celebrate', 'showoff',
]);
/** 天气词表与 assistant 的归一化快照一致；clear 表示没有雨雪雷风。 */
export const ACTION_WEATHERS = new Set(['clear', 'rain', 'snow', 'storm', 'wind']);
/** 反馈是封闭效果词表：内容只说「这是什么时刻」，mood/驱力的具体增量由宿主策略决定。 */
export const FEEDBACK_EFFECTS = new Set(['comfort', 'novelty', 'effort', 'relief', 'interrupt']);
/** 对话五拍里可被内容感知的阶段（idle 用缺省表示）。 */
export const ACTION_CHAT_PHASES = new Set(['open', 'listening', 'thinking', 'reply']);
const WHEN_KEYS = new Set(['scene', 'weather', 'chatPhase']);
const FEEDBACK_KEYS = new Set(['effect', 'strength']);
const KEYS = new Set([
  'id', 'label', 'states', 'priority', 'cooldownMs', 'interruptible', 'tags', 'lines',
  'intents', 'when', 'feedback', 'autonomous', 'weight', 'maxPerHour', 'roleplay',
]);

/** 动作的自主动机：只描述 Context，不写 mood/boredom 阈值（那是仲裁策略）。 */
export interface ActionWhen {
  scene?: string[];
  weather?: string[];
  chatPhase?: string[];
}

/** 动作结束后的状态回写：内容只能声明效果与强度，不能直接写 Mind 数值。 */
export interface ActionFeedback {
  effect: 'comfort' | 'novelty' | 'effort' | 'relief' | 'interrupt';
  /** 0..1；缺省按 1。 */
  strength?: number;
}

export interface ActionSpec {
  id: string;
  label: string;
  /** 该动作可播放的动画状态；多选时渲染器随机挑一个。 */
  states: string[];
  priority?: number;
  cooldownMs?: number;
  interruptible?: boolean;
  tags?: string[];
  /** 可选台词：按动画状态给短句，随机抽一句。 */
  lines?: Record<string, string[]>;
  /** 意图标签；没有 intents 的动作只能被 explicit 入口触发，不算自主内容。 */
  intents?: string[];
  when?: ActionWhen;
  feedback?: ActionFeedback;
  /** 是否进入自主选择；缺省 false。true 时必须声明非空 intents。 */
  autonomous?: boolean;
  /** 自主选择权重，0..1；缺省按 1。 */
  weight?: number;
  /** 自主预算：同一动作每小时最多被自主选中几次；由宿主/仲裁器强制执行。 */
  maxPerHour?: number;
  /** 角色扮演类（召唤/武器/天气控制）；只允许 play/showoff，不参与真实天气反应。 */
  roleplay?: boolean;
}

export interface ActionsFile {
  specVersion: number;
  actions: ActionSpec[];
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string' && s.length > 0);

function validateWhen(raw: unknown, base: string, issues: Issue[]): void {
  if (!isObject(raw)) { issues.push(issue(base, 'E_ACT_WHEN', 'when 必须是对象')); return; }
  for (const key of Object.keys(raw)) {
    if (!WHEN_KEYS.has(key)) issues.push(issue(`${base}.${key}`, 'E_ACT_WHEN_KEY', `未知字段 ${key}`));
  }
  if (raw.scene !== undefined && !isStringList(raw.scene)) {
    issues.push(issue(`${base}.scene`, 'E_ACT_WHEN_VALUE', 'scene 必须是非空字符串数组'));
  }
  if (raw.weather !== undefined
    && (!isStringList(raw.weather) || !raw.weather.every((w) => ACTION_WEATHERS.has(w)))) {
    issues.push(issue(`${base}.weather`, 'E_ACT_WHEN_VALUE', `weather 只能是 ${[...ACTION_WEATHERS].join(' / ')}`));
  }
  if (raw.chatPhase !== undefined
    && (!isStringList(raw.chatPhase) || !raw.chatPhase.every((p) => ACTION_CHAT_PHASES.has(p)))) {
    issues.push(issue(`${base}.chatPhase`, 'E_ACT_WHEN_VALUE', `chatPhase 只能是 ${[...ACTION_CHAT_PHASES].join(' / ')}`));
  }
}

function validateFeedback(raw: unknown, base: string, issues: Issue[]): void {
  if (!isObject(raw)) { issues.push(issue(base, 'E_ACT_FEEDBACK', 'feedback 必须是对象')); return; }
  for (const key of Object.keys(raw)) {
    if (!FEEDBACK_KEYS.has(key)) issues.push(issue(`${base}.${key}`, 'E_ACT_FEEDBACK_KEY', `未知字段 ${key}`));
  }
  if (typeof raw.effect !== 'string' || !FEEDBACK_EFFECTS.has(raw.effect)) {
    issues.push(issue(`${base}.effect`, 'E_ACT_FEEDBACK_VALUE', `effect 只能是 ${[...FEEDBACK_EFFECTS].join(' / ')}`));
  }
  if (raw.strength !== undefined && (!isNum(raw.strength) || raw.strength < 0 || raw.strength > 1)) {
    issues.push(issue(`${base}.strength`, 'E_ACT_FEEDBACK_VALUE', 'strength 必须是 0..1 的数字'));
  }
}

export function validateActions(input: unknown): Validation<ActionsFile> {
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_ACT_JSON', 'actions.json 必须是对象')] };
  }
  const issues: Issue[] = [];
  if (input.specVersion !== ACTIONS_SPEC_VERSION) {
    issues.push(issue('specVersion', 'E_ACT_VERSION', `必须为 ${ACTIONS_SPEC_VERSION}`));
  }
  const list = input.actions;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, issues: [...issues, issue('actions', 'E_ACT_EMPTY', 'actions 必须是非空数组')] };
  }
  if (list.length > MAX_ACTIONS) {
    issues.push(issue('actions', 'E_ACT_SIZE', `最多 ${MAX_ACTIONS} 个动作`));
  }
  const seen = new Set<string>();
  const out: ActionSpec[] = [];
  list.forEach((raw, index) => {
    const base = `actions.${index}`;
    if (!isObject(raw)) {
      issues.push(issue(base, 'E_ACT_ITEM', '动作必须是对象'));
      return;
    }
    for (const key of Object.keys(raw)) {
      if (!KEYS.has(key)) issues.push(issue(`${base}.${key}`, 'E_ACT_KEY', `未知字段 ${key}`));
    }
    const id = raw.id;
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      issues.push(issue(`${base}.id`, 'E_ACT_ID', 'id 必须匹配 [a-z0-9][a-z0-9-]{0,31}'));
    } else if (seen.has(id)) {
      issues.push(issue(`${base}.id`, 'E_ACT_DUP', `id 重复：${id}`));
    } else {
      seen.add(id);
    }
    if (typeof raw.label !== 'string' || !raw.label.trim()) {
      issues.push(issue(`${base}.label`, 'E_ACT_LABEL', 'label 不能为空'));
    }
    const states = raw.states;
    if (!Array.isArray(states) || states.length === 0
      || !states.every((s) => typeof s === 'string' && s.length > 0)) {
      issues.push(issue(`${base}.states`, 'E_ACT_STATES', 'states 必须是非空字符串数组'));
    }
    if (raw.priority !== undefined
      && (typeof raw.priority !== 'number' || !Number.isFinite(raw.priority))) {
      issues.push(issue(`${base}.priority`, 'E_ACT_PRIORITY', 'priority 必须是有限数字'));
    }
    if (raw.cooldownMs !== undefined
      && (typeof raw.cooldownMs !== 'number' || !Number.isFinite(raw.cooldownMs) || raw.cooldownMs < 0)) {
      issues.push(issue(`${base}.cooldownMs`, 'E_ACT_COOLDOWN', 'cooldownMs 必须是非负数'));
    }
    if (raw.interruptible !== undefined && typeof raw.interruptible !== 'boolean') {
      issues.push(issue(`${base}.interruptible`, 'E_ACT_INTERRUPTIBLE', 'interruptible 必须是布尔'));
    }
    if (raw.tags !== undefined
      && (!Array.isArray(raw.tags) || !raw.tags.every((t) => typeof t === 'string' && TAGS.has(t)))) {
      issues.push(issue(`${base}.tags`, 'E_ACT_TAG', `tags 只能是 ${[...TAGS].join(' / ')}`));
    }
    if (raw.lines !== undefined) {
      const lines = raw.lines;
      const okLines = isObject(lines) && Object.values(lines).every(
        (v) => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string' && s.length > 0),
      );
      if (!okLines) issues.push(issue(`${base}.lines`, 'E_ACT_LINES', 'lines 必须是 { 状态: 非空字符串数组 }'));
    }
    if (raw.intents !== undefined) {
      if (!isStringList(raw.intents)
        || !raw.intents.every((i) => INTENTS.has(i))
        || new Set(raw.intents).size !== raw.intents.length) {
        issues.push(issue(`${base}.intents`, 'E_ACT_INTENT', `intents 必须是不重复的 ${[...INTENTS].join(' / ')}`));
      }
    }
    if (raw.autonomous !== undefined && typeof raw.autonomous !== 'boolean') {
      issues.push(issue(`${base}.autonomous`, 'E_ACT_AUTONOMOUS', 'autonomous 必须是布尔'));
    }
    if (raw.weight !== undefined && (!isNum(raw.weight) || raw.weight < 0 || raw.weight > 1)) {
      issues.push(issue(`${base}.weight`, 'E_ACT_WEIGHT', 'weight 必须是 0..1 的数字'));
    }
    const budget = raw.maxPerHour;
    if (budget !== undefined
      && (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 0 || budget > 60)) {
      issues.push(issue(`${base}.maxPerHour`, 'E_ACT_BUDGET', 'maxPerHour 必须是 0..60 的整数'));
    }
    if (raw.roleplay !== undefined && typeof raw.roleplay !== 'boolean') {
      issues.push(issue(`${base}.roleplay`, 'E_ACT_ROLEPLAY', 'roleplay 必须是布尔'));
    }
    if (raw.autonomous === true && (!Array.isArray(raw.intents) || raw.intents.length === 0)) {
      issues.push(issue(`${base}.intents`, 'E_ACT_AUTONOMOUS', 'autonomous 动作必须声明非空 intents'));
    }
    if (raw.when !== undefined) validateWhen(raw.when, `${base}.when`, issues);
    if (raw.feedback !== undefined) validateFeedback(raw.feedback, `${base}.feedback`, issues);
    out.push(raw as unknown as ActionSpec);
  });
  if (issues.length) return { ok: false, issues };
  return { ok: true, value: { specVersion: ACTIONS_SPEC_VERSION, actions: out } };
}
