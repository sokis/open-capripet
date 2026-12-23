// 意图仲裁的纯函数核（零依赖：不读 store、不读时钟、无副作用）。
//
// 输入拆成两份：
//   Context = { scene, weather, chatPhase }        ← 宿主/场景，不是 Mind
//   Mind    = { mood, energy, patience, boredom, boundaries } ← 决策状态
// 内容只声明 intents / when(Context) / feedback(effect)，不写 mood 数值。
//
// 一份动作目录 + 一个 Intent + Context + Mind → 选哪个动作、给什么反馈。
// 真源在本包，构建后 输出到桌面运行时 dist/vendor/renderer/。

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp11 = (v: number): number => (v < -1 ? -1 : v > 1 ? 1 : v);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

export interface Weather {
  snow?: unknown;
  storm?: unknown;
  rain?: unknown;
  wind?: unknown;
}

export interface Context {
  scene?: string;
  weather?: Weather | null;
  chatPhase?: string;
}

export interface MindMood {
  valence?: number;
  arousal?: number;
}

export interface Mind {
  mood?: MindMood;
  energy?: number;
  patience?: number;
  boredom?: number;
  boundaries?: unknown;
}

export interface Intent {
  id?: string;
  kind?: string;
  source?: string;
  explicit?: boolean;
  chain?: boolean;
  actionHint?: string;
}

export interface When {
  scene?: string[];
  weather?: string[];
  chatPhase?: string[];
}

export interface ActionFeedback {
  effect?: string;
  strength?: number;
}

export interface Action {
  id: string;
  intents?: string[];
  autonomous?: boolean;
  extension?: boolean;
  when?: When;
  roleplay?: boolean;
  maxPerHour?: number;
  cooldownMs?: number;
  weight?: number;
  feedback?: ActionFeedback;
}

export interface SelectOpts {
  lastPlayedAt?: Record<string, number>;
  usedThisHour?: Record<string, number>;
}

export type FeedbackEffects = Record<string, {
  boredom?: number;
  patience?: number;
  energy?: number;
  mood?: { valence?: number; arousal?: number };
}>;

export type SelectResult =
  | { ok: false; reason: string; action?: Action }
  | { ok: true; action: Action; score: number; explicit: boolean };

export interface ActionResultRecord {
  intentId: string;
  source: string;
  kind: string;
  actionId: string | null;
  status: string;
  scope: "pet";
  explicit: boolean | null | undefined;
  chain: boolean | null | undefined;
  at: unknown;
  effect?: string;
  strength?: number;
  reason?: string;
}

// 自主生活的「愿意演」门槛（无聊值）。基础内容 0.45 是长期静默才会到的高位；
// 资料片是用户主动装的，门槛压到 0.22。
export const SELF_MIN_BOREDOM = 0.45;
export const EXT_SELF_MIN_BOREDOM = 0.22;

/** 这个动作自主开演需要多少无聊值：资料片更低（内容自带 extension 来源标记）。 */
export function selfMinBoredom(action: Action | null | undefined): number {
  return action && action.extension ? EXT_SELF_MIN_BOREDOM : SELF_MIN_BOREDOM;
}

/** 真实天气快照 → 行为词表里的一个天气键。雪 > 雷暴 > 雨 > 风 > 晴。 */
export function weatherKey(weather: Weather | null | undefined): string {
  if (!weather) return "clear";
  if (weather.snow) return "snow";
  if (weather.storm) return "storm";
  if (weather.rain) return "rain";
  if (num(weather.wind) >= 30) return "wind";
  return "clear";
}

/** 内容能看到的 Context；不含 mood/boredom/patience 等 Mind 字段。 */
export function contextNow(brief: { scene?: string; weather?: Weather | null } | null | undefined, chatBeat?: string | null): Context {
  return {
    scene: (brief && brief.scene) || "home",
    weather: (brief && brief.weather) || null,
    chatPhase: chatBeat || "idle",
  };
}

export function whenOk(when: When | null | undefined, context: Context | null | undefined): boolean {
  if (!when || typeof when !== "object") return true;
  const ctx: Context = context || {};
  if (Array.isArray(when.scene) && when.scene.length && !when.scene.includes(ctx.scene as string)) return false;
  if (Array.isArray(when.weather) && when.weather.length && !when.weather.includes(weatherKey(ctx.weather))) return false;
  if (Array.isArray(when.chatPhase) && when.chatPhase.length && !when.chatPhase.includes(ctx.chatPhase || "idle")) return false;
  return true;
}

export function cooldownReady(action: { cooldownMs?: number } | null | undefined, now: number, lastPlayedAt: unknown): boolean {
  const cd = action && action.cooldownMs;
  if (typeof cd !== "number" || !Number.isFinite(cd) || cd <= 0) return true;
  return !(typeof lastPlayedAt === "number" && Number.isFinite(lastPlayedAt) && now - lastPlayedAt < cd);
}

export function intentWeight(kind: string | undefined, mind: Mind | null | undefined, context: Context | null | undefined): number {
  const boredom = clamp01(num(mind && mind.boredom));
  const patience = clamp01(num(mind && mind.patience, 1));
  const energy = clamp01(num(mind && mind.energy, 0.5));
  const valence = clamp11(num(mind && mind.mood && mind.mood.valence));
  switch (kind) {
    case "play": return 0.2 + boredom * 0.8;
    case "seek": return boredom * (0.4 + (1 - patience) * 0.6);
    case "comfort": return 1 - (valence + 1) / 2;
    case "rest": return 1 - energy;
    case "celebrate": return 0.4 + (valence + 1) / 2 * 0.6;
    case "showoff": return 0.3 + boredom * 0.4;
    case "react_weather": return context && weatherKey(context.weather) !== "clear" ? 1 : 0;
    default: return 1;
  }
}

/** 单个动作对某个 intent 的得分；0 表示不可选。 */
export function scoreAction(
  action: Action | null | undefined,
  intent: Intent,
  context: Context | null | undefined,
  mind: Mind | null | undefined,
  now: number,
  lastPlayedAt: unknown,
  usedThisHour = 0,
): number {
  if (!action || !Array.isArray(action.intents) || !action.intents.length) return 0;
  if (!action.intents.includes(intent.kind as string)) return 0;
  if (intent.explicit !== true && action.autonomous !== true) return 0;
  if (intent.explicit !== true && intent.source === "self"
    && clamp01(num(mind && mind.boredom)) < selfMinBoredom(action)) return 0;
  if (!whenOk(action.when, context)) return 0;
  if (action.roleplay === true && intent.kind !== "play" && intent.kind !== "showoff") return 0;
  if (typeof action.maxPerHour === "number" && usedThisHour >= action.maxPerHour) return 0;
  if (!cooldownReady(action, now, lastPlayedAt)) return 0;
  const weight = clamp01(num(action.weight, 1));
  return weight * intentWeight(intent.kind, mind, context);
}

/**
 * 选择动作。显式 actionHint 优先；`intent.explicit` 是唯一允许越过
 * autonomous/when 的开关。非显式路径必须 autonomous=true。
 */
export function selectAction(
  actions: Action[] | null | undefined,
  intent: Intent,
  context: Context | null | undefined,
  mind: Mind | null | undefined,
  now: number,
  opts: SelectOpts = {},
): SelectResult {
  const list: Action[] = Array.isArray(actions) ? actions : [];
  const lastPlayedAt: Record<string, number> = opts.lastPlayedAt || {};
  const usedThisHour: Record<string, number> = opts.usedThisHour || {};
  const hint = intent && typeof intent.actionHint === "string" ? intent.actionHint : "";
  if (hint) {
    const action = list.find((a) => a && a.id === hint) || null;
    if (!action) return { ok: false, reason: "unknown-action" };
    if (intent.explicit !== true && intent.chain !== true) {
      if (action.autonomous !== true) return { ok: false, reason: "not-autonomous", action };
      if (!whenOk(action.when, context)) return { ok: false, reason: "when", action };
      if (intent.source === "self"
        && clamp01(num(mind && mind.boredom)) < selfMinBoredom(action)) {
        return { ok: false, reason: "not-bored", action };
      }
    }
    if (!cooldownReady(action, now, lastPlayedAt[action.id])) {
      return { ok: false, reason: "cooldown", action };
    }
    return { ok: true, action, score: 1, explicit: true };
  }
  let best: Action | null = null;
  let bestScore = 0;
  for (const action of list) {
    const score = scoreAction(
      action, intent, context, mind, now,
      lastPlayedAt[action.id], num(usedThisHour[action.id]),
    );
    if (score <= 0) continue;
    if (!best || score > bestScore || (score === bestScore && action.id < best.id)) {
      best = action;
      bestScore = score;
    }
  }
  if (!best) return { ok: false, reason: "no-match" };
  return { ok: true, action: best, score: bestScore, explicit: false };
}

/** 反馈效果表由宿主定义（内容只说 effect，不说数值）。 */
export const FEEDBACK_EFFECTS: FeedbackEffects = {
  comfort: { boredom: -0.2, patience: 0.02, energy: 0.01, mood: { valence: 0.06 } },
  novelty: { boredom: -0.25, patience: 0, energy: -0.02, mood: { arousal: 0.05 } },
  effort: { boredom: -0.1, patience: 0, energy: -0.04, mood: { valence: -0.01 } },
  relief: { boredom: -0.05, patience: 0.06, energy: 0.05, mood: { valence: 0.02 } },
  interrupt: { boredom: -0.02, patience: 0, energy: 0, mood: { valence: -0.02 } },
};

export interface FeedbackMind {
  patience: number;
  boredom: number;
  energy: number;
  mood: { valence: number; arousal: number };
}

/** 动作结束后的纯反馈：只算新值，不写 state；非 acted/completed 不应用。 */
export function applyFeedback(
  mind: Mind | null | undefined,
  feedback: ActionFeedback | null | undefined,
  status = "acted",
  effects: FeedbackEffects = FEEDBACK_EFFECTS,
): FeedbackMind {
  const base: FeedbackMind = {
    patience: clamp01(num(mind && mind.patience)),
    boredom: clamp01(num(mind && mind.boredom)),
    energy: clamp01(num(mind && mind.energy)),
    mood: {
      valence: clamp11(num(mind && mind.mood && mind.mood.valence)),
      arousal: clamp01(num(mind && mind.mood && mind.mood.arousal)),
    },
  };
  if (status !== "acted" && status !== "completed") return base;
  if (!feedback || typeof feedback !== "object") return base;
  const effect = effects[feedback.effect || ""];
  if (!effect) return base;
  const strength = clamp01(num(feedback.strength, 1));
  return {
    patience: clamp01(base.patience + num(effect.patience) * strength),
    boredom: clamp01(base.boredom + num(effect.boredom) * strength),
    energy: clamp01(base.energy + num(effect.energy) * strength),
    mood: {
      valence: clamp11(base.mood.valence + num(effect.mood && effect.mood.valence) * strength),
      arousal: clamp01(base.mood.arousal + num(effect.mood && effect.mood.arousal) * strength),
    },
  };
}

/** 统一结果记录；intentId 由调用方生成，保证同一意图可对账。 */
export function actionResult(
  intent: Intent | null | undefined,
  action: Action | null | undefined,
  status: string,
  now: unknown,
  reason?: string,
): ActionResultRecord {
  const allowed = new Set(["acted", "completed", "interrupted", "refused", "cancelled", "skipped"]);
  return {
    intentId: String(intent && intent.id ? intent.id : ""),
    source: String(intent && intent.source ? intent.source : "self"),
    kind: String(intent && intent.kind ? intent.kind : "play"),
    actionId: action && action.id ? action.id : null,
    status: allowed.has(status) ? status : "acted",
    scope: "pet",
    explicit: intent && intent.explicit === true,
    chain: intent && intent.chain === true,
    at: now,
    ...(action && action.feedback && action.feedback.effect
      ? { effect: action.feedback.effect, strength: num(action.feedback.strength, 1) }
      : {}),
    ...(reason ? { reason } : {}),
  };
}
