import { PackSpecError, issue } from './errors.ts';
import { isObject } from './guards.ts';
import { DRIVE_DEFAULTS } from './drives.ts';
import { agentStateFallbacks, planStates } from './roles.ts';
import { applyTraits } from './traits.ts';
import { ENV_BEHAVIOR_KEYS } from './validate-env.ts';
import type {
  EnvManifest,
  PackManifest,
  RuntimeAnimation,
  RuntimeConfig,
  StateSpec,
} from './types.ts';
import type { ActionsFile } from './validate-actions.ts';

const CLICK_REACTIONS = ['cheer', 'look_left', 'rise', 'interact', 'crouch', 'land', 'greet'] as const;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const RUNTIME_BEHAVIOR_DEFAULTS: Record<string, unknown> = {
  idleTimeoutSec: 180,
  idleBubbleSec: 12,
  sleepAutoWakeSec: 30,
  transition: { type: 'motion-compensated-warp + elastic-settle', renderer: 'webgl2', settleMs: 100 },
  aware: {
    enabled: true, sampleMs: 50, radiusPx: 3.2, rushSpeed: 1.05, rushCooldownMs: 10000,
    stillMs: 11000, curiousCooldownMs: 30000, nudgeCooldownMs: 22000,
    longPressMs: 620, wheelCooldownMs: 300,
  },
  tech: { enabled: true, circuit: 1.0, nightTint: 1.0, tailSway: 1.0 },
  motion: {
    // 与 capricorn 的实机调参一致：起步 0→巡航约 0.23s，刹车/掉头刹停约 0.19s。
    // turnMs 是掉头刹停的兜底上限（正常在 v<=8px/s 时先转身）。
    accelPx: 400, brakePx: 480, easeDist: 52, turnMs: 420,
    dashAccelPct: 0.22, dashDecelPct: 0.32, dashEndRatio: 0.45,
  },
  mood: {
    enabled: false, springMs: 1350, damping: 0.92, reportMs: 1000, actionCooldownMs: 9000,
    motion: {
      speed: [0.6, 1.3], accel: [0.72, 1.36], pulse: [0.68, 1.38], rest: [0.55, 1.65],
      dashChance: [0.3, 1.55], lean: [0.68, 1.42],
    },
    visual: {
      breathFreq: [0.62, 1.92], breathAmp: [0.62, 1.55], bob: [0.55, 1.7], fin: [0.58, 1.65],
      glow: [0, 0.52], rim: [0.38, 1], warm: [0, 1],
    },
    micro: { interval: [0.58, 1.68], blink: [0.5, 1.85], poke: [0.62, 1.4] },
    actions: {
      excited: ['cheer', 'rise', 'land'], happy: ['cheer', 'greet', 'rise'],
      focused: ['look_left', 'look_right'], calm: ['rise', 'sink', 'look_left'],
      tired: ['sink', 'crouch'], stressed: ['crouch', 'land', 'look_right'], low: ['sink', 'crouch'],
    },
  },
  swim: {
    strokeFrames: 5, pulsePhase: 4.66, stridePx: 22.8, strokesPerLoop: 12, pulse: 0.2,
    bobAmp: 0.018, leanAmp: 0.1, stretchAmp: 0.038, finLag: 0.7, crossfadeMs: 190, poseSpring: 0.16,
    // 行走动画的最低帧率：位移锁相在低速（专注情境 0.6×）下会把 20fps 拖成 12fps 的慢动作，
    // 低于这个值时按时间补帧，代价是低速时脚底轻微打滑。
    minFps: 16,
  },
  roam: {
    enabled: true, restMs: 1600, maxLegMs: 7000, stepMin: 150, stepMax: 460, slopeMax: 0.55,
    speedScale: 1.9, pauseAfterInteractMs: 6000, edgePeekPx: 30, dashChance: 0.16,
  },
  micro: {
    enabled: true, intervalMs: [1500, 3600], noRepeat: 4, chainMax: 3,
    idleActionMs: [5500, 13000],
    // @deprecated S2 起无人读取：无聊 onset 看 drives.boredom.riseAfterMs。
    // v18 冻结参考里仍有此键，删除要等 v19 升级流程。
    boredAfterMs: 45000,
    quietHours: [23, 6],
  },
  drives: DRIVE_DEFAULTS,
  systemMonitor: { enabled: true, intervalMs: 2000, busyCpuPct: 55, busyHoldMs: 6000, cooldownMs: 45000 },
  facing: { mirrorOnMove: true, dashDrift: true },
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// 默认值取自 capricorn 调参：walk 步幅系数 0.475 = 1.9×5/20，dash 0.2273 ≈ 1.9×5/22（速度倍率 × 摆尾帧数 / 状态 fps）。
// 只填空缺字段（??=），pack 显式提供的 moveSpeed/swim/phase 一律原样保留。
function applyAnimationDefaults(state: string, anim: RuntimeAnimation): void {
  if (state === 'walk') {
    anim.moveSpeed ??= 48;
    anim.swim ??= { stridePx: round2(anim.moveSpeed * 0.475), strokesPerLoop: 12 };
    anim.phase ??= { min: 0.62, max: 1.18 };
  } else if (state === 'dash') {
    anim.moveSpeed ??= 210;
    anim.swim ??= { stridePx: round2(anim.moveSpeed * 0.2273), strokesPerLoop: 6.2 };
    anim.phase ??= { min: 1, max: 1 };
  }
}

export function sortEnvs(envs: EnvManifest[]): EnvManifest[] {
  return [...envs].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** 递归合并：对象逐键下钻，数组/叶子整体替换并 structuredClone，避免与源共享引用。 */
function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(source)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const current = target[key];
    if (isObject(current) && isObject(value)) deepMerge(current, value);
    else target[key] = structuredClone(value);
  }
}

function filterMoodActions(behaviors: Record<string, unknown>, present: Set<string>): void {
  const mood = behaviors.mood;
  if (!isObject(mood) || !isObject(mood.actions)) return;
  for (const [key, value] of Object.entries(mood.actions)) {
    if (Array.isArray(value)) {
      mood.actions[key] = value.filter((v) => typeof v === 'string' && present.has(v));
    }
  }
}

export function buildRuntimeConfig(
  pack: PackManifest,
  envs: EnvManifest[] = [],
  actions?: ActionsFile,
): RuntimeConfig {
  const plan = planStates(pack);
  const present = new Set(plan.present);

  const animations: Record<string, RuntimeAnimation> = {};
  for (const [state, spec] of Object.entries(pack.animations)) {
    const clone = structuredClone(spec) as StateSpec & Record<string, unknown>;
    delete clone.role;
    delete clone.sheet;
    const anim = clone as unknown as RuntimeAnimation;
    applyAnimationDefaults(state, anim);
    animations[state] = anim;
  }

  const behaviors: Record<string, unknown> = structuredClone(RUNTIME_BEHAVIOR_DEFAULTS);
  if (isObject(pack.behaviors)) deepMerge(behaviors, pack.behaviors);
  applyTraits(behaviors, pack.traits);
  const bubble: Record<string, unknown> = isObject(pack.bubble)
    ? structuredClone(pack.bubble)
    : { enabled: false };

  // 倍率层：同一路径只取最高优先级情境的值（升序迭代，后者覆盖），最后统一相乘。
  const mul: { speed?: number; idleTimeout?: number; idleBubble?: number } = {};
  for (const env of sortEnvs(envs)) {
    for (const [state, ov] of Object.entries(env.override.animations ?? {})) {
      if (!Object.hasOwn(animations, state)) {
        throw new PackSpecError([issue(`env.${env.id}.animations.${state}`, 'E_ENV_STATE', '状态不在包内')]);
      }
      const target = animations[state]!;
      if (ov.fps !== undefined) target.fps = ov.fps;
      if (ov.loop !== undefined) target.loop = ov.loop;
      if (ov.priority !== undefined) target.priority = ov.priority;
    }
    for (const [key, value] of Object.entries(env.override.behaviors ?? {})) {
      if (!ENV_BEHAVIOR_KEYS.has(key)) {
        throw new PackSpecError([issue(`env.${env.id}.behaviors.${key}`, 'E_ENV_BEHAVIOR', '不在白名单内')]);
      }
      if (!Object.hasOwn(behaviors, key)) {
        throw new PackSpecError([issue(`env.${env.id}.behaviors.${key}`, 'E_ENV_BEHAVIOR', '包内没有该 behavior')]);
      }
      const current = behaviors[key];
      if (isObject(current) && isObject(value)) {
        deepMerge(current, value);
      } else if (isObject(current)) {
        // 防御纵深：只针对「对象组被覆盖成非对象」——默认值是对象、env 却给了 null/数字时，
        // 渲染器会读到 undefined → NaN。正常情况下 validateEnv 已拦截，这里兜住绕过校验
        // 直接调用的情况；标量键（如 idleTimeoutSec）走下面的 else 分支正常赋值。
        throw new PackSpecError([
          issue(`env.${env.id}.behaviors.${key}`, 'E_ENV_BEHAVIOR', '必须是对象'),
        ]);
      } else {
        behaviors[key] = structuredClone(value);
      }
    }
    if (env.override.bubble) {
      deepMerge(bubble, env.override.bubble);
    }
    const mb = isObject(env.override.mul) && isObject(env.override.mul.behaviors)
      ? env.override.mul.behaviors
      : null;
    if (mb) {
      if (isObject(mb.roam) && typeof mb.roam.speedScale === 'number') mul.speed = mb.roam.speedScale;
      if (typeof mb.idleTimeoutSec === 'number') mul.idleTimeout = mb.idleTimeoutSec;
      if (typeof mb.idleBubbleSec === 'number') mul.idleBubble = mb.idleBubbleSec;
    }
  }

  if (mul.speed !== undefined && isObject(behaviors.roam)) {
    if (typeof behaviors.roam.speedScale === 'number') behaviors.roam.speedScale *= mul.speed;
  }
  if (mul.idleTimeout !== undefined && typeof behaviors.idleTimeoutSec === 'number') {
    behaviors.idleTimeoutSec *= mul.idleTimeout;
  }
  if (mul.idleBubble !== undefined && typeof behaviors.idleBubbleSec === 'number') {
    behaviors.idleBubbleSec *= mul.idleBubble;
  }

  if (plan.dashDisabled && isObject(behaviors.roam)) {
    behaviors.roam.dashChance = 0;
  }
  filterMoodActions(behaviors, present);
  const interactions = isObject(behaviors.interactions) ? behaviors.interactions : {};
  behaviors.interactions = {
    ...interactions,
    clickReactions: CLICK_REACTIONS.filter((s) => present.has(s)),
  };

  const config: RuntimeConfig = {
    version: pack.runtimeConfigVersion,
    language: pack.persona.language,
    petName: pack.persona.name,
    canvas: structuredClone(pack.canvas),
    anchor: pack.anchor,
    animations,
    // 可热更新键的唯一真源：渲染器 config:patch 只认这份清单，不再维护第二份白名单。
    patchableKeys: [...ENV_BEHAVIOR_KEYS],
  };
  config.viewSets = isObject(pack.viewSets)
    ? structuredClone(pack.viewSets)
    : { enabled: false };
  config.bubble = bubble;
  if (pack.persona.address) config.petAddress = pack.persona.address;
  config.behaviors = behaviors;
  // 目录透传给渲染器：点击轮播与话术导演都只读这一份，不再各写一套池子。
  config.actions = actions ? structuredClone(actions.actions) : [];
  // Agent 语义状态缺失时的回退由宿主算好，渲染器只读结果，不在运行时重复策略。
  config.stateFallbacks = agentStateFallbacks(present);
  return config;
}
