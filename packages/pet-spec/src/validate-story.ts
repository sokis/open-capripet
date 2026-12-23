// validate-story.ts — 剧情数据（纯结构校验，零 I/O）。
//
// spec v2：
//   拍（beat）= 一段多行台词 + 可选动作 + 可选条件；整条剧情有 title/intro/when/end。
// spec v1 的 `steps[]` 仍接受并**归一**成 beats（每步一条 pet 台词），旧文件不用改。
// 动作/状态的引用校验在 pet-core（需要基础包与会话上下文）。
import { issue, type Issue, type Validation } from './errors.ts';
import { isObject } from './guards.ts';

export const STORY_SPEC_VERSION = 2;
export const STORY_SPEC_VERSION_V1 = 1;
export const MAX_STORY_BEATS = 64;
/** 兼容旧名：v1 的 steps 与 v2 的 beats 是同一个上限。 */
export const MAX_STORY_STEPS = MAX_STORY_BEATS;
export const MAX_STORY_INTRO = 280;
export const MAX_STORY_TITLE = 40;
export const MAX_STORY_LINE = 80;
export const MAX_STORY_LINES_PER_BEAT = 4;
export const MAX_STORY_LINES_TOTAL = 128;
export const STORY_HOLD_MIN = 800;
// 上限从 6s 提到 12s：内置 poseidon-dlc 的「海王降临」升级成 119 帧 @12fps（≈9.9s），
// 6s 会把它的剧情步切成 34%，长版动画在剧情里永远看不到。上限仍是硬边界，防坏数据卡死。
export const STORY_HOLD_MAX = 12000;
export const STORY_WAIT_MAX = 4000;

const V2_KEYS = new Set(['specVersion', 'id', 'title', 'intro', 'when', 'beats', 'end']);
const V1_KEYS = new Set(['specVersion', 'intro', 'steps']);
const BEAT_KEYS = new Set(['id', 'lines', 'action', 'state', 'holdMs', 'waitMs', 'when', 'skipIfSeen', 'note']);
const STEP_KEYS = new Set(['action', 'state', 'line', 'holdMs']);
const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ACTION_RE = ID_RE;
const WHO = new Set(['pet', 'narration']);
const WHEN_KEYS: Record<string, Set<string>> = {
  scene: new Set(['home', 'work', 'out', 'leisure', 'social', 'rest']),
  weather: new Set(['clear', 'rain', 'snow', 'storm', 'wind']),
  chatPhase: new Set(['idle', 'open', 'sent', 'thinking', 'reply', 'closed']),
  timeRange: new Set(['morning', 'day', 'evening', 'night']),
};

export interface StoryLine {
  who: 'pet' | 'narration';
  text: string;
}

/** 条件词汇与行为侧 whenOk 同源：只允许场景/天气/对话阶段/时段。 */
export interface StoryWhen {
  scene?: string[];
  weather?: string[];
  chatPhase?: string[];
  timeRange?: string[];
}

export interface StoryBeat {
  id: string;
  lines: StoryLine[];
  action?: string;
  state?: string;
  holdMs?: number;
  waitMs?: number;
  when?: StoryWhen;
  skipIfSeen?: boolean;
}

/** v1 步骤（旧面板/旧宿主继续读这个投影）。 */
export interface StoryStep {
  action: string;
  /** 可选：固定播放该动作的某个状态；缺省取 states[0]。 */
  state?: string;
  /** 可选：单行台词（≤80 字符）。 */
  line?: string;
  /** 可选：本步停留毫秒；缺省按片长计算。 */
  holdMs?: number;
}

export interface StoryFile {
  specVersion: number;
  id?: string;
  title?: string;
  intro?: string;
  when?: StoryWhen;
  beats: StoryBeat[];
  end?: { lines: StoryLine[] };
  /** v1 兼容投影：v2 文件里等于带 action 的 beat 投影。 */
  steps: StoryStep[];
}

const len = (s: string) => Array.from(s).length;

function readWhen(raw: unknown, base: string, issues: Issue[]): StoryWhen | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) {
    issues.push(issue(base, 'E_STORY_WHEN', 'when 必须是对象'));
    return undefined;
  }
  const out: StoryWhen = {};
  for (const [key, value] of Object.entries(raw)) {
    const allowed = WHEN_KEYS[key];
    if (!allowed) {
      issues.push(issue(`${base}.${key}`, 'E_STORY_WHEN', `未知条件 ${key}`));
      continue;
    }
    if (!Array.isArray(value) || value.length === 0) {
      issues.push(issue(`${base}.${key}`, 'E_STORY_WHEN', `${key} 必须是非空字符串数组`));
      continue;
    }
    const list: string[] = [];
    for (const item of value) {
      if (typeof item !== 'string' || !allowed.has(item)) {
        issues.push(issue(`${base}.${key}`, 'E_STORY_WHEN', `${key} 不支持取值 ${String(item)}`));
        continue;
      }
      list.push(item);
    }
    if (list.length) out[key as keyof StoryWhen] = list;
  }
  return Object.keys(out).length ? out : undefined;
}

function readLines(raw: unknown, base: string, issues: Issue[]): StoryLine[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    issues.push(issue(base, 'E_STORY_LINES', 'lines 必须是数组'));
    return [];
  }
  if (raw.length > MAX_STORY_LINES_PER_BEAT) {
    issues.push(issue(base, 'E_STORY_LINES', `每拍最多 ${MAX_STORY_LINES_PER_BEAT} 行`));
  }
  const out: StoryLine[] = [];
  raw.forEach((item, index) => {
    const at = `${base}.${index}`;
    if (!isObject(item)) {
      issues.push(issue(at, 'E_STORY_LINES', '台词必须是对象 {who,text}'));
      return;
    }
    const who = item.who === undefined ? 'pet' : item.who;
    if (typeof who !== 'string' || !WHO.has(who)) {
      issues.push(issue(`${at}.who`, 'E_STORY_WHO', 'who 只能是 pet / narration'));
      return;
    }
    const text = item.text;
    if (typeof text !== 'string' || !text.trim()) {
      issues.push(issue(`${at}.text`, 'E_STORY_LINE', 'text 必须是非空字符串'));
      return;
    }
    if (len(text) > MAX_STORY_LINE) {
      issues.push(issue(`${at}.text`, 'E_STORY_LINE', `text 超过 ${MAX_STORY_LINE} 字符`));
      return;
    }
    if (/[\r\n]/.test(text)) {
      issues.push(issue(`${at}.text`, 'E_STORY_LINE', 'text 必须是单行'));
      return;
    }
    for (const key of Object.keys(item)) {
      if (key !== 'who' && key !== 'text') {
        issues.push(issue(`${at}.${key}`, 'E_STORY_KEY', `未知字段 ${key}`));
      }
    }
    out.push({ who: who as StoryLine['who'], text });
  });
  return out;
}

function checkHold(raw: unknown, base: string, issues: Issue[]): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < STORY_HOLD_MIN || raw > STORY_HOLD_MAX) {
    issues.push(issue(`${base}.holdMs`, 'E_STORY_HOLD', `holdMs 必须在 ${STORY_HOLD_MIN}..${STORY_HOLD_MAX}`));
    return undefined;
  }
  return raw;
}

function checkWait(raw: unknown, base: string, issues: Issue[]): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > STORY_WAIT_MAX) {
    issues.push(issue(`${base}.waitMs`, 'E_STORY_WAIT', `waitMs 必须在 0..${STORY_WAIT_MAX}`));
    return undefined;
  }
  return raw;
}

function checkIntro(raw: unknown, issues: Issue[]): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !raw.trim()) {
    issues.push(issue('intro', 'E_STORY_INTRO', 'intro 必须是非空字符串'));
    return undefined;
  }
  if (len(raw) > MAX_STORY_INTRO) {
    issues.push(issue('intro', 'E_STORY_INTRO', `intro 超过 ${MAX_STORY_INTRO} 字符`));
    return undefined;
  }
  return raw;
}

function projectionOf(beats: StoryBeat[]): StoryStep[] {
  return beats
    .filter((b) => typeof b.action === 'string')
    .map((b) => {
      const step: StoryStep = { action: b.action as string };
      if (b.state) step.state = b.state;
      const pet = b.lines.find((l) => l.who === 'pet') || b.lines[0];
      if (pet) step.line = pet.text;
      if (typeof b.holdMs === 'number') step.holdMs = b.holdMs;
      return step;
    });
}

/** v1：steps[] → beats[]，每步一拍、一条 pet 台词。 */
function normalizeV1(input: Record<string, unknown>, issues: Issue[]): StoryFile | null {
  const steps = input.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    issues.push(issue('steps', 'E_STORY_STEPS', 'steps 必须是非空数组'));
    return null;
  }
  if (steps.length > MAX_STORY_STEPS) {
    issues.push(issue('steps', 'E_STORY_STEPS', `最多 ${MAX_STORY_STEPS} 步`));
  }
  const beats: StoryBeat[] = [];
  const keep: StoryStep[] = [];
  steps.forEach((raw, index) => {
    const base = `steps.${index}`;
    if (!isObject(raw)) {
      issues.push(issue(base, 'E_STORY_STEP', '步骤必须是对象'));
      return;
    }
    for (const key of Object.keys(raw)) {
      if (!STEP_KEYS.has(key)) issues.push(issue(`${base}.${key}`, 'E_STORY_KEY', `未知字段 ${key}`));
    }
    if (typeof raw.action !== 'string' || !ACTION_RE.test(raw.action)) {
      issues.push(issue(`${base}.action`, 'E_STORY_ACTION', 'action 必须匹配 [a-z0-9][a-z0-9-]{0,31}'));
      return;
    }
    if (raw.state !== undefined && (typeof raw.state !== 'string' || !raw.state.trim())) {
      issues.push(issue(`${base}.state`, 'E_STORY_STATE', 'state 必须是非空字符串'));
    }
    let line: string | undefined;
    if (raw.line !== undefined) {
      if (typeof raw.line !== 'string' || !raw.line.trim()) {
        issues.push(issue(`${base}.line`, 'E_STORY_LINE', 'line 必须是非空字符串'));
      } else if (len(raw.line) > MAX_STORY_LINE) {
        issues.push(issue(`${base}.line`, 'E_STORY_LINE', `line 超过 ${MAX_STORY_LINE} 字符`));
      } else if (/[\r\n]/.test(raw.line)) {
        issues.push(issue(`${base}.line`, 'E_STORY_LINE', 'line 必须是单行'));
      } else {
        line = raw.line;
      }
    }
    const holdMs = checkHold(raw.holdMs, base, issues);
    const step: StoryStep = { action: raw.action };
    const beat: StoryBeat = { id: `b${index + 1}`, lines: [] };
    if (typeof raw.state === 'string' && raw.state.trim()) { step.state = raw.state; beat.state = raw.state; }
    if (line) { step.line = line; beat.lines = [{ who: 'pet', text: line }]; }
    if (holdMs !== undefined) { step.holdMs = holdMs; beat.holdMs = holdMs; }
    beat.action = raw.action;
    keep.push(step);
    beats.push(beat);
  });
  const intro = checkIntro(input.intro, issues);
  if (issues.length) return null;
  const value: StoryFile = { specVersion: STORY_SPEC_VERSION, beats, steps: keep };
  if (intro) value.intro = intro;
  return value;
}

function normalizeV2(input: Record<string, unknown>, issues: Issue[]): StoryFile | null {
  const rawBeats = input.beats;
  if (!Array.isArray(rawBeats) || rawBeats.length === 0) {
    issues.push(issue('beats', 'E_STORY_BEATS', 'beats 必须是非空数组'));
    return null;
  }
  if (rawBeats.length > MAX_STORY_BEATS) {
    issues.push(issue('beats', 'E_STORY_BEATS', `最多 ${MAX_STORY_BEATS} 拍`));
  }
  const beats: StoryBeat[] = [];
  const ids = new Set<string>();
  let totalLines = 0;
  rawBeats.forEach((raw, index) => {
    const base = `beats.${index}`;
    if (!isObject(raw)) {
      issues.push(issue(base, 'E_STORY_BEAT', '拍必须是对象'));
      return;
    }
    for (const key of Object.keys(raw)) {
      if (!BEAT_KEYS.has(key)) issues.push(issue(`${base}.${key}`, 'E_STORY_KEY', `未知字段 ${key}`));
    }
    const id = raw.id === undefined ? `b${index + 1}` : raw.id;
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      issues.push(issue(`${base}.id`, 'E_STORY_BEAT_ID', 'id 必须匹配 [a-z0-9][a-z0-9-]{0,31}'));
    } else if (ids.has(id)) {
      issues.push(issue(`${base}.id`, 'E_STORY_BEAT_ID', `拍 id 重复：${id}`));
    } else {
      ids.add(id);
    }
    const lines = readLines(raw.lines, `${base}.lines`, issues);
    totalLines += lines.length;
    let action: string | undefined;
    if (raw.action !== undefined) {
      if (typeof raw.action !== 'string' || !ACTION_RE.test(raw.action)) {
        issues.push(issue(`${base}.action`, 'E_STORY_ACTION', 'action 必须匹配 [a-z0-9][a-z0-9-]{0,31}'));
      } else {
        action = raw.action;
      }
    }
    if (raw.state !== undefined && (typeof raw.state !== 'string' || !raw.state.trim())) {
      issues.push(issue(`${base}.state`, 'E_STORY_STATE', 'state 必须是非空字符串'));
    }
    if (raw.state !== undefined && action === undefined) {
      issues.push(issue(`${base}.state`, 'E_STORY_STATE', 'state 只在给了 action 时有意义'));
    }
    const holdMs = checkHold(raw.holdMs, base, issues);
    if (raw.holdMs !== undefined && action === undefined) {
      issues.push(issue(`${base}.holdMs`, 'E_STORY_HOLD', 'holdMs 只在给了 action 时有意义'));
    }
    const waitMs = checkWait(raw.waitMs, base, issues);
    const when = readWhen(raw.when, `${base}.when`, issues);
    if (raw.skipIfSeen !== undefined && typeof raw.skipIfSeen !== 'boolean') {
      issues.push(issue(`${base}.skipIfSeen`, 'E_STORY_BEAT', 'skipIfSeen 必须是布尔值'));
    }
    if (raw.note !== undefined && typeof raw.note !== 'string') {
      issues.push(issue(`${base}.note`, 'E_STORY_BEAT', 'note 必须是字符串'));
    }
    if (!lines.length && !action) {
      issues.push(issue(base, 'E_STORY_BEAT_EMPTY', '拍至少要有一行台词或一个动作'));
      return;
    }
    const beat: StoryBeat = { id: typeof id === 'string' ? id : `b${index + 1}`, lines };
    if (action) beat.action = action;
    if (typeof raw.state === 'string' && raw.state.trim() && action) beat.state = raw.state;
    if (holdMs !== undefined && action) beat.holdMs = holdMs;
    if (waitMs !== undefined) beat.waitMs = waitMs;
    if (when) beat.when = when;
    if (raw.skipIfSeen === true) beat.skipIfSeen = true;
    beats.push(beat);
  });
  if (totalLines > MAX_STORY_LINES_TOTAL) {
    issues.push(issue('beats', 'E_STORY_LINES', `整条剧情最多 ${MAX_STORY_LINES_TOTAL} 行台词`));
  }
  let id: string | undefined;
  if (input.id !== undefined) {
    if (typeof input.id !== 'string' || !ID_RE.test(input.id)) {
      issues.push(issue('id', 'E_STORY_ID', 'id 必须匹配 [a-z0-9][a-z0-9-]{0,31}'));
    } else {
      id = input.id;
    }
  }
  let title: string | undefined;
  if (input.title !== undefined) {
    if (typeof input.title !== 'string' || !input.title.trim()) {
      issues.push(issue('title', 'E_STORY_TITLE', 'title 必须是非空字符串'));
    } else if (len(input.title) > MAX_STORY_TITLE) {
      issues.push(issue('title', 'E_STORY_TITLE', `title 超过 ${MAX_STORY_TITLE} 字符`));
    } else {
      title = input.title;
    }
  }
  const intro = checkIntro(input.intro, issues);
  const when = readWhen(input.when, 'when', issues);
  let end: { lines: StoryLine[] } | undefined;
  if (input.end !== undefined) {
    if (!isObject(input.end)) {
      issues.push(issue('end', 'E_STORY_END', 'end 必须是对象'));
    } else {
      for (const key of Object.keys(input.end)) {
        if (key !== 'lines') issues.push(issue(`end.${key}`, 'E_STORY_KEY', `未知字段 ${key}`));
      }
      const lines = readLines(input.end.lines, 'end.lines', issues);
      if (!lines.length) issues.push(issue('end.lines', 'E_STORY_END', 'end 至少要有一行台词'));
      if (lines.length) end = { lines };
    }
  }
  if (issues.length) return null;
  const value: StoryFile = { specVersion: STORY_SPEC_VERSION, beats, steps: projectionOf(beats) };
  if (id) value.id = id;
  if (title) value.title = title;
  if (intro) value.intro = intro;
  if (when) value.when = when;
  if (end) value.end = end;
  return value;
}

export function validateStory(input: unknown): Validation<StoryFile> {
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_STORY_JSON', 'story.json 必须是对象')] };
  }
  const issues: Issue[] = [];
  const version = input.specVersion;
  if (version === STORY_SPEC_VERSION_V1) {
    for (const key of Object.keys(input)) {
      if (!V1_KEYS.has(key)) issues.push(issue(key, 'E_STORY_KEY', `未知字段 ${key}`));
    }
    const value = normalizeV1(input, issues);
    return value ? { ok: true, value } : { ok: false, issues };
  }
  if (version === STORY_SPEC_VERSION) {
    for (const key of Object.keys(input)) {
      if (!V2_KEYS.has(key)) issues.push(issue(key, 'E_STORY_KEY', `未知字段 ${key}`));
    }
    const value = normalizeV2(input, issues);
    return value ? { ok: true, value } : { ok: false, issues };
  }
  issues.push(issue('specVersion', 'E_STORY_VERSION', `必须为 ${STORY_SPEC_VERSION_V1} 或 ${STORY_SPEC_VERSION}`));
  return { ok: false, issues };
}
