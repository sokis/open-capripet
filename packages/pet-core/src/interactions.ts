import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  PackSpecError,
  issue,
  validateInteractions,
  type InteractionEvent,
  type InteractionRule,
  type InteractionWeather,
  type InteractionsFile,
  type TimeWindow,
} from '@xpet/pet-spec';

const MAX_BYTES = 256 * 1024;
const EMPTY: InteractionsFile = { specVersion: 1, rules: [] };

/** 读取并校验包级 interactions.json；缺失时返回空规则。 */
export function loadInteractions(root: string): InteractionsFile {
  const file = join(root, 'interactions.json');
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    return { specVersion: 1, rules: [] };
  }
  if (size > MAX_BYTES) {
    throw new PackSpecError([issue('interactions.json', 'E_INT_SIZE', `interactions.json 超过 ${MAX_BYTES} 字节`)]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new PackSpecError([
      issue('interactions.json', 'E_INT_JSON', `无法解析：${(error as Error).message}`),
    ]);
  }
  const result = validateInteractions(parsed);
  if (!result.ok) throw new PackSpecError(result.issues);
  return result.value ?? EMPTY;
}

export interface InteractionContext {
  event: InteractionEvent;
  weather: InteractionWeather;
  scene: string | null;
  state: string;
  now: Date;
}

function minuteOfDay(hhmm: string): number {
  const parts = hhmm.split(':');
  return Number(parts[0] ?? 0) * 60 + Number(parts[1] ?? 0);
}

function inWindow(window: TimeWindow, date: Date): boolean {
  const cur = date.getHours() * 60 + date.getMinutes();
  const from = minuteOfDay(window.from);
  const to = minuteOfDay(window.to);
  // 校验阶段已保证 from !== to；跨午夜按「或」处理。
  return from < to ? cur >= from && cur < to : cur >= from || cur < to;
}

/** 按文件顺序取第一条全部条件命中的规则。 */
export function matchInteraction(
  rules: InteractionRule[],
  ctx: InteractionContext,
): InteractionRule | null {
  for (const rule of rules) {
    const when = rule.when;
    if (when.event && !when.event.includes(ctx.event)) continue;
    if (when.weather && !when.weather.includes(ctx.weather)) continue;
    if (when.scene && (!ctx.scene || !when.scene.includes(ctx.scene))) continue;
    if (when.state && !when.state.includes(ctx.state)) continue;
    if (when.time && !when.time.some((w) => inWindow(w, ctx.now))) continue;
    return rule;
  }
  return null;
}
