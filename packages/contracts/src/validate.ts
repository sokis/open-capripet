import { FRAME_SIZE, SPRITE_SCHEMA_VERSION, type SpriteManifest } from './sprites.ts';
import { MOVING_STATES, PET_STATES, type Facing, type PetState } from './pet.ts';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

/** 与 tools/stroke_profile.py 的 facing_profile() 同一条判据，别在两个地方各写一套。 */
export function facingFromTailBias(biasPx: number, threshold = 8): Facing {
  if (biasPx > threshold) return 'left';
  if (biasPx < -threshold) return 'right';
  return 'front';
}

/**
 * manifest 的运行时校验：不依赖任何第三方库，Vite 应用与未来的 TS 主进程都能直接调用。
 * 这里只验结构；「sheet 裁回来是否与源帧逐像素相等」由 check_sprites.py 负责。
 */
export function validateManifest(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (typeof input !== 'object' || input === null) {
    return { ok: false, errors: ['manifest 必须是对象'] };
  }
  const m = input as Partial<SpriteManifest>;

  if (m.schemaVersion !== SPRITE_SCHEMA_VERSION) {
    errors.push(`schemaVersion=${String(m.schemaVersion)}，期望 ${SPRITE_SCHEMA_VERSION}`);
  }
  if (m.sheetFormat !== 'png') errors.push(`sheetFormat=${String(m.sheetFormat)}，期望 png`);
  if (m.frameSize?.w !== FRAME_SIZE || m.frameSize?.h !== FRAME_SIZE) {
    errors.push(`frameSize=${JSON.stringify(m.frameSize)}，期望 ${FRAME_SIZE}×${FRAME_SIZE}`);
  }
  if (m.padding !== 0) errors.push(`padding=${String(m.padding)}，v1 规范固定为 0`);

  const sheets = m.sheets ?? ({} as SpriteManifest['sheets']);
  const states = m.states ?? ({} as SpriteManifest['states']);
  const sheetKeys = Object.keys(sheets);
  const stateKeys = Object.keys(states);

  for (const st of PET_STATES) {
    if (!sheetKeys.includes(st)) errors.push(`sheets 缺少状态 ${st}`);
    if (!stateKeys.includes(st)) errors.push(`states 缺少状态 ${st}`);
  }
  for (const extra of sheetKeys.filter((k) => !PET_STATES.includes(k as PetState))) {
    errors.push(`sheets 出现未知状态 ${extra}`);
  }

  for (const [st, sheet] of Object.entries(sheets)) {
    if (!sheet || !Array.isArray(sheet.frames) || sheet.frames.length === 0) {
      errors.push(`${st}: frames 为空`);
      continue;
    }
    for (const f of sheet.frames) {
      if (f.w !== FRAME_SIZE || f.h !== FRAME_SIZE) {
        errors.push(`${st}#${f.index}: 帧尺寸 ${f.w}×${f.h} 非法`);
      }
      if (f.x < 0 || f.y < 0 || f.x + f.w > sheet.width || f.y + f.h > sheet.height) {
        errors.push(`${st}#${f.index}: rect 越出 sheet ${sheet.width}×${sheet.height}`);
      }
      if (!/^[a-f0-9]{64}$/.test(f.sha256)) {
        errors.push(`${st}#${f.index}: sha256 格式不对`);
      }
    }
    const meta = states[st as PetState];
    if (meta && meta.frames !== sheet.frames.length) {
      errors.push(`${st}: states.frames=${meta.frames} 与 sheets.frames=${sheet.frames.length} 不一致`);
    }
  }

  // v18 事故：walk/dash 被误标 front，向右漫游变成倒退。移动状态必须服从像素实测。
  for (const st of MOVING_STATES) {
    const meta = states[st];
    if (!meta) {
      errors.push(`移动状态 ${st} 缺少元数据`);
      continue;
    }
    if (!meta.mirrorOnMove) errors.push(`${st}: mirrorOnMove 必须为 true`);
    if (meta.facing !== meta.facingMeasured) {
      errors.push(`${st}: 配置 facing=${meta.facing} 与像素实测 ${meta.facingMeasured} 不一致`);
    }
  }

  return { ok: errors.length === 0, errors };
}
