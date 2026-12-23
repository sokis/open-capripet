import { PET_STATES } from '@xpet/contracts';
import { issue, type Issue, type Validation } from './errors.ts';
import { isObject } from './guards.ts';
import type { TimeWindow } from './types.ts';

export const INTERACTIONS_SPEC_VERSION = 1;
export const MAX_INTERACTION_RULES = 50;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WHEN_KEYS = new Set(['event', 'weather', 'scene', 'time', 'state']);
const DO_KEYS = new Set(['bubble', 'tone', 'play', 'task']);
const TONES = new Set(['calm', 'curious', 'warn']);
const WEATHERS = new Set(['rain', 'snow', 'clear']);

export type InteractionEvent = 'click';
export type InteractionWeather = 'rain' | 'snow' | 'clear';
export type InteractionTone = 'calm' | 'curious' | 'warn';

export interface InteractionWhen {
  event?: InteractionEvent[];
  weather?: InteractionWeather[];
  scene?: string[];
  time?: TimeWindow[];
  state?: string[];
}

export interface InteractionTask {
  title: string;
  dueMin?: number;
}

export interface InteractionAction {
  bubble?: string;
  tone?: InteractionTone;
  play?: string;
  task?: InteractionTask;
}

export interface InteractionRule {
  id: string;
  when: InteractionWhen;
  do: InteractionAction;
}

export interface InteractionsFile {
  specVersion: number;
  rules: InteractionRule[];
}

const nonEmptyStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.length > 0);

function validateTime(raw: unknown, path: string, issues: Issue[]): void {
  if (!Array.isArray(raw) || raw.length === 0) {
    issues.push(issue(path, 'E_INT_WHEN', 'time 必须是非空数组'));
    return;
  }
  for (const w of raw) {
    if (
      !isObject(w) ||
      typeof w.from !== 'string' ||
      typeof w.to !== 'string' ||
      !TIME_RE.test(w.from) ||
      !TIME_RE.test(w.to) ||
      w.from === w.to
    ) {
      issues.push(issue(path, 'E_INT_WHEN', 'time 需要 HH:MM 且 from !== to'));
    }
  }
}

export function validateInteractions(input: unknown): Validation<InteractionsFile> {
  const issues: Issue[] = [];
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_INT_JSON', 'interactions.json 必须是对象')] };
  }
  if (input.specVersion !== INTERACTIONS_SPEC_VERSION) {
    issues.push(issue('specVersion', 'E_INT_VERSION', `必须为 ${INTERACTIONS_SPEC_VERSION}`));
  }
  const rules = input.rules;
  if (!Array.isArray(rules) || rules.length === 0 || rules.length > MAX_INTERACTION_RULES) {
    issues.push(issue('rules', 'E_INT_RULES', `必须是 1–${MAX_INTERACTION_RULES} 条规则`));
    return { ok: false, issues };
  }

  const seen = new Set<string>();
  rules.forEach((rule, index) => {
    const base = `rules[${index}]`;
    if (!isObject(rule)) {
      issues.push(issue(base, 'E_INT_RULES', '规则必须是对象'));
      return;
    }
    if (typeof rule.id !== 'string' || !ID_RE.test(rule.id)) {
      issues.push(issue(`${base}.id`, 'E_INT_ID', 'id 必须匹配 ^[a-z0-9][a-z0-9-]{0,31}$'));
    } else if (seen.has(rule.id)) {
      issues.push(issue(`${base}.id`, 'E_INT_ID', `规则 id 重复：${rule.id}`));
    } else {
      seen.add(rule.id);
    }

    const when = rule.when;
    if (!isObject(when)) {
      issues.push(issue(`${base}.when`, 'E_INT_WHEN', 'when 必须是对象'));
    } else {
      const keys = Object.keys(when);
      if (keys.length === 0 || keys.some((k) => !WHEN_KEYS.has(k))) {
        issues.push(issue(`${base}.when`, 'E_INT_WHEN', '只能包含 event/weather/scene/time/state，且至少一项'));
      }
      if (when.event !== undefined) {
        if (!nonEmptyStrings(when.event) || when.event.some((e) => e !== 'click')) {
          issues.push(issue(`${base}.when.event`, 'E_INT_WHEN', 'M3 只支持 click'));
        }
      }
      if (when.weather !== undefined) {
        if (!nonEmptyStrings(when.weather) || when.weather.some((w) => !WEATHERS.has(w))) {
          issues.push(issue(`${base}.when.weather`, 'E_INT_WHEN', '只能是 rain/snow/clear'));
        }
      }
      if (when.scene !== undefined && !nonEmptyStrings(when.scene)) {
        issues.push(issue(`${base}.when.scene`, 'E_INT_WHEN', 'scene 必须是非空字符串数组'));
      }
      if (when.state !== undefined) {
        const states = when.state;
        if (!nonEmptyStrings(states)) {
          issues.push(issue(`${base}.when.state`, 'E_INT_WHEN', 'state 必须是非空字符串数组'));
        } else {
          for (const state of states) {
            if (!(PET_STATES as readonly string[]).includes(state)) {
              issues.push(issue(`${base}.when.state`, 'E_INT_WHEN', `未知状态：${state}`));
            }
          }
        }
      }
      if (when.time !== undefined) validateTime(when.time, `${base}.when.time`, issues);
    }

    const action = rule.do;
    if (!isObject(action)) {
      issues.push(issue(`${base}.do`, 'E_INT_DO', 'do 必须是对象'));
      return;
    }
    const doKeys = Object.keys(action);
    if (doKeys.length === 0 || doKeys.some((k) => !DO_KEYS.has(k))) {
      issues.push(issue(`${base}.do`, 'E_INT_DO', '只能包含 bubble/tone/play/task，且至少一项'));
    }
    if (action.bubble !== undefined) {
      if (typeof action.bubble !== 'string' || !action.bubble || action.bubble.length > 200) {
        issues.push(issue(`${base}.do.bubble`, 'E_INT_DO', 'bubble 必须是 1–200 字符'));
      }
    }
    if (action.tone !== undefined && (typeof action.tone !== 'string' || !TONES.has(action.tone))) {
      issues.push(issue(`${base}.do.tone`, 'E_INT_DO', 'tone 只能是 calm/curious/warn'));
    }
    if (action.play !== undefined) {
      if (typeof action.play !== 'string' || !(PET_STATES as readonly string[]).includes(action.play)) {
        issues.push(issue(`${base}.do.play`, 'E_INT_DO', `未知状态：${String(action.play)}`));
      }
    }
    if (action.task !== undefined) {
      const task = action.task;
      if (
        !isObject(task) ||
        typeof task.title !== 'string' ||
        !task.title ||
        task.title.length > 80
      ) {
        issues.push(issue(`${base}.do.task.title`, 'E_INT_DO', 'task.title 必须是 1–80 字符'));
      } else if (
        task.dueMin !== undefined &&
        (typeof task.dueMin !== 'number' || !Number.isInteger(task.dueMin) || task.dueMin < 1 || task.dueMin > 1440)
      ) {
        issues.push(issue(`${base}.do.task.dueMin`, 'E_INT_DO', 'dueMin 必须是 1–1440 的整数'));
      }
    }
  });

  if (issues.length) return { ok: false, issues };
  return { ok: true, value: input as unknown as InteractionsFile };
}
