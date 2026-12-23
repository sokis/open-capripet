// 动作目录查询与播放仲裁（纯函数）。
// 未知 id 返回 null / 拒绝；调用方不得回退到任意状态。
// 真源在本包，构建后 输出到桌面运行时 dist/vendor/renderer/。

export interface CatalogAction {
  id: string;
  label?: string;
  states?: string[];
  cooldownMs?: number;
  interruptible?: boolean;
  priority?: number;
  autonomous?: boolean;
  extension?: boolean;
  lines?: Record<string, string[]>;
  feedback?: { effect?: string; strength?: number };
}

export interface AnimationSpec {
  priority?: number;
  loop?: boolean;
  frames?: number;
  fps?: number;
  next?: string;
}

export type Animations = Record<string, AnimationSpec | undefined>;

export function findAction(actions: CatalogAction[] | null | undefined, id: unknown): CatalogAction | null {
  if (!Array.isArray(actions) || typeof id !== "string" || !id) return null;
  return actions.find((a) => a.id === id) || null;
}

/** 按状态反查目录动作；多状态动作（look-away / nod）也能命中。 */
export function findActionByState(actions: CatalogAction[] | null | undefined, stateName: unknown): CatalogAction | null {
  if (!Array.isArray(actions) || typeof stateName !== "string" || !stateName) return null;
  return actions.find((a) => Array.isArray(a.states) && a.states.includes(stateName)) || null;
}

/**
 * 动作台词选择：目录 lines 只有包默认语言；切到其他语言时优先用已按语言加载的
 * persona 台词，避免英文模式点动作冒出中文。
 */
export function actionLinesFor(
  action: CatalogAction | null | undefined,
  stateName: string,
  stateLines: Record<string, string[]> | null | undefined,
  language: unknown,
  defaultLanguage: unknown,
): string[] {
  const lines = action && action.lines && Array.isArray(action.lines[stateName])
    ? action.lines[stateName]
    : [];
  if (defaultLanguage && language && language !== defaultLanguage) {
    const localized = stateLines && stateLines[stateName];
    if (Array.isArray(localized) && localized.length) return localized;
  }
  return lines;
}

/** 目录 priority 若有则参与仲裁，否则回退到动画配置的 priority（与 canInterrupt 同一标尺）。 */
export function actionPriority(
  action: CatalogAction | null | undefined,
  stateName: string,
  animations: Animations | null | undefined,
): number {
  if (action && typeof action.priority === "number" && Number.isFinite(action.priority)) {
    return action.priority;
  }
  const spec = animations && animations[stateName];
  return (spec && spec.priority) ?? 0;
}

// 循环动作的收尾：DLC 的动作素材是 loop 的（方便剧情按住台词时持续播放），
// 但「点一下就永远停在这个动作里」是 bug——看完一轮就回 idle。
export const ACTION_END_PAD_MS = 160;

export interface AutoReturnResult {
  next: string;
  delayMs: number;
}

/**
 * 循环动作播完一轮后该回到哪个状态、等多久。
 * - 非循环动作交给 frame.js 的 spec.next 收尾，这里返回 null；
 * - 常驻循环态（idle/walk/dash/sleep）不是目录动作，不排收尾；
 * - 剧情显式给了 holdMs 时，按 holdMs 收尾。
 */
export function actionAutoReturn({
  action, state, animations, holdMs,
}: {
  action?: CatalogAction | null;
  state?: string;
  animations?: Animations | null;
  holdMs?: number;
} = {}): AutoReturnResult | null {
  const spec = action && state && animations ? animations[state] : null;
  if (!spec || spec.loop !== true) return null;
  if (state === "idle" || state === "walk" || state === "dash" || state === "sleep") return null;
  const frames = Number(spec.frames) > 0 ? Number(spec.frames) : 32;
  const fps = Number(spec.fps) > 0 ? Number(spec.fps) : 12;
  const loopMs = Math.round(frames / fps * 1000);
  const hold = typeof holdMs === "number" && holdMs > 0 ? holdMs : loopMs;
  return {
    next: spec.next || "idle",
    delayMs: Math.max(600, Math.min(8000, hold + ACTION_END_PAD_MS)),
  };
}

/** 当前目录动作是否仍在播放（姿态还落在该动作的 states 里）。 */
export function isActionActive(action: CatalogAction | null | undefined, currentState: string | null | undefined): boolean {
  return !!(action && currentState && Array.isArray(action.states) && action.states.includes(currentState));
}

/**
 * 是否允许用 next 打断 cur。与 machine.canInterrupt 同一规则：
 * 默认 nextPriority >= curPriority；当前动作 interruptible === false 时需严格更高。
 */
export function canPlayOver({
  currentState, currentAction, nextState, nextAction, animations,
}: {
  currentState?: string;
  currentAction?: CatalogAction | null;
  nextState?: string;
  nextAction?: CatalogAction | null;
  animations?: Animations | null;
}): boolean {
  if (currentState === nextState) return true;
  const active = isActionActive(currentAction, currentState);
  const curP = actionPriority(active ? currentAction : null, currentState as string, animations);
  const nextP = actionPriority(nextAction, nextState as string, animations);
  if (active && currentAction && currentAction.interruptible === false) return nextP > curP;
  return nextP >= curP;
}

export interface DecidePlayInput {
  actions?: CatalogAction[] | null;
  id?: unknown;
  now?: number;
  lastPlayedAt?: unknown;
  currentState?: string;
  currentAction?: CatalogAction | null;
  animations?: Animations | null;
  preferredState?: string;
  cycle?: number;
  ignoreBusy?: boolean;
}

export type DecidePlayResult =
  | { ok: false; reason: string }
  | { ok: true; action: CatalogAction; state: string };

/**
 * 唯一播放仲裁：未知 id、冷却中、不可打断时拒绝。
 * preferredState 必须落在该动作的 states 且配置里有对应动画，否则按 cycle 轮转挑一个。
 * `ignoreBusy` 只供显式预览序列使用（越过优先级仲裁），仍校验动作/状态/冷却。
 */
export function decidePlayAction({
  actions, id, now, lastPlayedAt,
  currentState, currentAction,
  animations, preferredState, cycle = 0, ignoreBusy = false,
}: DecidePlayInput): DecidePlayResult {
  const action = findAction(actions, id);
  if (!action) return { ok: false, reason: "unknown" };

  const cooldown = action.cooldownMs;
  if (typeof cooldown === "number" && cooldown > 0 && typeof lastPlayedAt === "number"
      && Number.isFinite(lastPlayedAt) && (now as number) - lastPlayedAt < cooldown) {
    return { ok: false, reason: "cooldown" };
  }

  const candidates = (Array.isArray(action.states) ? action.states : [])
    .filter((s) => animations && animations[s]) as string[];
  if (!candidates.length) return { ok: false, reason: "no-state" };

  // 缺省状态按 cycle 轮转而不是随机：门禁/测试可复现。
  const nextState = preferredState && candidates.includes(preferredState)
    ? preferredState
    : candidates[Math.abs(Math.trunc(cycle)) % candidates.length] as string;

  if (!ignoreBusy && !canPlayOver({
    currentState, currentAction, nextState, nextAction: action, animations,
  })) {
    return { ok: false, reason: "busy" };
  }

  return { ok: true, action, state: nextState };
}
