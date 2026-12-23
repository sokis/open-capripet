/** 桌宠动画状态。与 apps/desktop/runtime/src/renderer/config.json 的 animations 键一一对应。 */
export const PET_STATES = [
  'idle',
  'walk',
  'drag',
  'drop',
  'sleep',
  'greet',
  'interact',
  'crouch',
  'cheer',
  'land',
  'look_left',
  'look_right',
  'rise',
  'sink',
  'dash',
  'poseidon',
  'surf',
  'bubble',
  'fish',
  'heart',
  'spin',
  'portal',
  'summonfish',
  'rapids',
  'weather',
  'arsenal',
  'friends',
  'beach',
  'bikini',
  // Agent 工作语义（可选）：由外部宠物包或未来的原生美术提供；缺失时运行时回退到已有状态。
  'working',
  'waiting',
  'review',
  'failed',
] as const;

export type PetState = (typeof PET_STATES)[number];

/** 只有这两个状态会真实位移，因此需要按移动方向镜像；其余是站定动作，不镜像。 */
export const MOVING_STATES = ['walk', 'dash'] as const satisfies readonly PetState[];

export type Facing = 'front' | 'left' | 'right';

export interface SwimSpec {
  stridePx: number;
  strokesPerLoop: number;
}

export interface AnimationSpec {
  fps: number;
  loop: boolean;
  priority: number;
  facing: Facing;
  next?: string;
  moveSpeed?: number;
  swim?: SwimSpec;
  phase?: { min: number; max: number };
}

export interface FacingConfig {
  profile: string;
  mirrorOnMove: boolean;
  dashDrift: boolean;
  note?: string;
}

export interface SwimConfig {
  strokeFrames: number;
  pulsePhase: number;
  stridePx: number;
  strokesPerLoop: number;
  pulse: number;
  crossfadeMs: number;
  [key: string]: number | string;
}

export interface RoamConfig {
  enabled: boolean;
  speedScale: number;
  dashChance: number;
  slopeMax: number;
  [key: string]: number | boolean | string;
}

export interface PetConfig {
  version: number;
  canvas: { width: number; height: number; scale: number };
  anchor: string;
  animations: Record<PetState, AnimationSpec>;
  viewSets: {
    enabled: boolean;
    sets?: Record<string, { dir: string; label: string }>;
    [key: string]: unknown;
  };
  behaviors: {
    swim: SwimConfig;
    roam: RoamConfig;
    facing: FacingConfig;
    mood: { enabled: boolean; [key: string]: unknown };
    [key: string]: unknown;
  };
  /** 可热更新/情境覆盖的 behaviors 键；真源是 pet-spec 的 ENV_BEHAVIOR_KEYS。 */
  patchableKeys?: string[];
  [key: string]: unknown;
}

/** 由 tools/stroke_profile.py 从像素实测生成，勿手改。 */
export interface PetProfile {
  strokeFrames: number;
  strokeHz: number;
  pulsePhase: number;
  cruisePxPerSec: number;
  walk: SwimSpec;
  dash: SwimSpec & { frames: number; fps: number };
  facing: Record<string, { facing: Facing; tailBiasPx: number; frames: number }>;
  [key: string]: unknown;
}

export const isPetState = (value: string): value is PetState =>
  (PET_STATES as readonly string[]).includes(value);
