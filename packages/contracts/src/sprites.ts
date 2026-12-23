import type { Facing, PetState, SwimSpec } from './pet.ts';

/**
 * 雪碧图（sprite sheet）契约 v1。
 *
 * 规范要点：
 * - 每个动画状态一张 sheet，帧按「行优先」排列，列数固定，不留 padding。
 * - 帧尺寸统一 256×256 RGBA；sheet 尺寸 = columns*256 × rows*256。
 * - manifest 是唯一真源：帧 rect、源文件名、逐帧 sha256、fps/loop/facing、
 *   stride、像素实测朝向、配置版本、源帧总摘要都写在里面。
 * - 生成物必须可由 packages/pet-assets/scripts/build_sprites.py 逐字节复现，
 *   并由 check_sprites.py 做「从 sheet 裁回 → 与原 PNG 逐像素相等」的 round-trip 校验。
 * - 运行态默认仍读散帧；renderer 支持 ?atlas=1 切到 sheet，切换不改变逐帧结果。
 */
export const SPRITE_SCHEMA_VERSION = 1 as const;
export const FRAME_SIZE = 256 as const;
export const SHEET_COLUMNS = 10 as const;
export const SPRITE_SOURCE_DIR = 'packs/capricorn/source' as const;

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpriteFrame extends FrameRect {
  /** 帧序号，等于源文件名 frame_NNN.png 的 NNN。 */
  index: number;
  source: string;
  /** 源帧 RGBA 原始字节的 sha256，用于发现素材被误改。 */
  sha256: string;
}

export interface SpriteSheet {
  file: string;
  width: number;
  height: number;
  columns: number;
  rows: number;
  frames: SpriteFrame[];
}

export interface SpriteStateMeta {
  fps: number;
  loop: boolean;
  priority: number;
  /** 配置里声明的朝向，决定 renderer 是否镜像。 */
  facing: Facing;
  /** stroke_profile.py 从像素实测的朝向，可能与 facing 不同（站定动作故意不镜像）。 */
  facingMeasured: Facing;
  tailBiasPx: number;
  /** 只有 MOVING_STATES 会按移动方向镜像。 */
  mirrorOnMove: boolean;
  moveSpeed?: number;
  swim?: SwimSpec;
  frames: number;
}

export interface SpriteManifest {
  schemaVersion: typeof SPRITE_SCHEMA_VERSION;
  generatedBy: string;
  frameSize: { w: number; h: number };
  padding: number;
  columns: number;
  sheetFormat: 'png';
  /** 状态 → sheet 描述。键必须与 PET_STATES 一致。 */
  sheets: Record<PetState, SpriteSheet>;
  /** 状态 → 动画/朝向元数据。 */
  states: Record<PetState, SpriteStateMeta>;
  source: {
    configVersion: number;
    profileFile: string;
    frameCount: number;
    /** 所有源帧 sha256 按「状态/帧序号」排序后拼接的摘要，保证可复现。 */
    digest: string;
    movingStates: readonly string[];
  };
}

export type AssetSource = 'frames' | 'atlas';
