import type { Facing, PetState, SwimSpec } from '@xpet/contracts';
import type { ActionSpec } from './validate-actions.ts';

export const SPEC_VERSION = 1;
export const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;
export const RESERVED_PACK_IDS = ['capricorn'] as const;

export const SHEET_COLUMNS = 10;
// 10 列 × 32 行 × 256 = 8192 高；超过这个帧数就必须突破 sheet 边长上限。
export const MAX_STATE_FRAMES = 320;
export const MAX_SHEET_SIDE = 8192;
// 单帧停留时长上限（毫秒）：防止明显错误的超大值把动画钉死在一帧上。
export const MAX_FRAME_DURATION_MS = 60_000;

export type RequiredRole = 'idle' | 'move' | 'drag' | 'drop';
export const REQUIRED_ROLES: readonly RequiredRole[] = ['idle', 'move', 'drag', 'drop'];

export const REQUIRED_ROLE_STATE: Record<RequiredRole, PetState> = {
  idle: 'idle',
  move: 'walk',
  drag: 'drag',
  drop: 'drop',
};

export interface StateSpec {
  role?: RequiredRole;
  sheet?: string;
  fps: number;
  loop: boolean;
  priority: number;
  facing: Facing;
  next?: string;
  moveSpeed?: number;
  swim?: SwimSpec;
  phase?: { min: number; max: number };
  /** 逐帧停留时长（毫秒），长度须等于该状态帧数；缺省时按 fps 播放。 */
  frameDurationsMs?: number[];
}

export interface PersonaSpec {
  name: string;
  address?: string;
  language: string;
  languages?: string[];
  dir: string;
}

export interface PetTraits {
  energy?: number;
  clinginess?: number;
  curiosity?: number;
  laziness?: number;
}

export interface PackManifest {
  /** 清单种类；缺省时按路径推断为 pack。 */
  kind?: 'pack';
  specVersion: number;
  id: string;
  name: string;
  version: string;
  runtimeConfigVersion: number;
  canvas: { width: number; height: number; scale: number };
  anchor: string;
  animations: Record<string, StateSpec>;
  persona: PersonaSpec;
  bubble?: Record<string, unknown>;
  behaviors?: Record<string, unknown>;
  traits?: PetTraits;
  viewSets?: Record<string, unknown>;
}

export interface SkinManifest {
  /** 清单种类；缺省时按路径推断为 skin。 */
  kind?: 'skin';
  specVersion: number;
  id: string;
  name: string;
  sprites: string;
  persona?: string;
}

/**
 * 内容扩展包（DLC）清单。与皮肤相反：皮肤只换已有状态的外观，扩展包只**新增**状态，
 * 不改基础包本体。`sprites/manifest.json`（v2 子集）或 `sprites/atlas.json`（单图集子集）
 * 只包含新增状态，roles 由基础包继承。
 */
export interface ExtensionManifest {
  /** 清单种类；缺省时按路径推断为 extension。 */
  kind?: 'extension';
  specVersion: number;
  id: string;
  name: string;
  version: string;
  /** 绑定的基础包；扩展的状态依赖基础包的画布/角色，必须匹配。 */
  requires: { packId: string };
  sprites: string;
  persona?: string;
  /** 可选：新增动作的触发规则片段（仅主动触发）。 */
  actions?: string;
  /** 可选：资料片剧情页数据（步骤 + 简介）。 */
  story?: string;
  /** 可选：对基础包 behaviors 的白名单覆盖。 */
  behaviors?: Record<string, unknown>;
}

export interface TimeWindow {
  from: string;
  to: string;
}

export interface DateRule {
  month?: number;
  day?: number;
}

export interface EnvCondition {
  time?: TimeWindow[];
  date?: DateRule[];
  weather?: string[];
  assistantScene?: string[];
}

export interface AnimationOverride {
  fps?: number;
  loop?: boolean;
  priority?: number;
}

export interface EnvOverride {
  animations?: Record<string, AnimationOverride>;
  behaviors?: Record<string, unknown>;
  bubble?: Record<string, unknown>;
  skin?: string;
  pack?: string;
  /** 相对倍率层：同一路径取最高优先级情境的值，作用于绝对覆盖之后。 */
  mul?: { behaviors?: Record<string, unknown> };
}

export interface EnvManifest {
  /** 清单种类；缺省时按路径推断为 env。 */
  kind?: 'env';
  specVersion: number;
  id: string;
  name: string;
  priority: number;
  minActiveMs?: number;
  when: EnvCondition;
  override: EnvOverride;
}

export interface RuntimeAnimation {
  fps: number;
  loop: boolean;
  priority: number;
  facing: Facing;
  next?: string;
  moveSpeed?: number;
  swim?: SwimSpec;
  phase?: { min: number; max: number };
  /** 逐帧停留时长（毫秒），长度须等于该状态帧数；缺省时按 fps 播放。 */
  frameDurationsMs?: number[];
}

export interface RuntimeConfig {
  version: number;
  language: string;
  petName: string;
  petAddress?: string;
  canvas: { width: number; height: number; scale: number };
  anchor: string;
  animations: Record<string, RuntimeAnimation>;
  viewSets?: Record<string, unknown>;
  bubble?: Record<string, unknown>;
  behaviors?: Record<string, unknown>;
  /** 包级动作目录（actions.json）；旧包没有时为空数组。 */
  actions?: ActionSpec[];
  /** 可热更新/情境覆盖的 behaviors 键；真源是 validate-env 的 ENV_BEHAVIOR_KEYS。 */
  patchableKeys?: string[];
  /** 可选 Agent 语义状态缺失时的回退目标（只列缺失项，值一定在 animations 里）。 */
  stateFallbacks?: Record<string, string>;
}

export interface SpriteFrameV2 {
  index: number;
  source?: string;
  sha256: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpriteSheetV2 {
  file: string;
  /** 单图集生成的运行时视图用：同值表示这些 state 共享同一张整图，渲染器可只解码一次。 */
  asset?: string;
  width: number;
  height: number;
  columns: number;
  rows: number;
  frames: SpriteFrameV2[];
}

export interface SpriteStateMetaV2 {
  role?: string;
  fps: number;
  loop: boolean;
  priority: number;
  facing: Facing;
  frames: number;
  /** capricorn 严格模式保留的像素实测真值；通用包可省略。 */
  facingMeasured?: Facing;
  tailBiasPx?: number;
  mirrorOnMove?: boolean;
  moveSpeed?: number;
  swim?: SwimSpec;
  /** 逐帧停留时长（毫秒），长度须等于 frames；缺省时按 fps 播放。 */
  frameDurationsMs?: number[];
}

/** 运行时多方向注视帧（来自单图集 looks）；矩形相对共享图集。 */
export interface SpriteLookFrameV2 {
  /** 屏幕方向角：0°=正上，顺时针；单位度，[0,360)。 */
  angle: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpriteLooksV2 {
  file: string;
  /** 与 states 共用整图时的 asset 键（渲染器据此只解码一次）。 */
  asset?: string;
  frames: SpriteLookFrameV2[];
}

/** 运行时方向移动帧（来自单图集 walkLeft），向左走时优先于镜像 walk。 */
export interface SpriteDirectionalFrameV2 {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpriteWalkLeftV2 {
  file: string;
  asset?: string;
  frames: SpriteDirectionalFrameV2[];
}

export interface SpriteManifestV2 {
  schemaVersion: 2;
  generatedBy?: string;
  frameSize: { w: number; h: number };
  padding: number;
  columns: number;
  sheetFormat: 'png';
  sheets: Record<string, SpriteSheetV2>;
  states: Record<string, SpriteStateMetaV2>;
  roles: Record<string, string>;
  /** 可选：多方向注视帧（外部宠物 v2 图集第 9/10 行的 16 向 look 行）。 */
  looks?: SpriteLooksV2;
  /** 可选：向左移动帧（外部宠物 running-left 行）；缺省时渲染器镜像 walk。 */
  walkLeft?: SpriteWalkLeftV2;
  source?: {
    digest: string;
    frameCount: number;
    packId?: string;
    configVersion?: number;
    profileFile?: string;
    movingStates?: string[];
  };
}
