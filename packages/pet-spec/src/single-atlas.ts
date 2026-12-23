import { issue, type Issue, type Validation } from './errors.ts';
import { isObject } from './guards.ts';
import { validateFrameDurations } from './frame-durations.ts';
import type { Facing } from '@xpet/contracts';
import {
  MAX_SHEET_SIDE,
  REQUIRED_ROLES,
  SHEET_COLUMNS,
  type SpriteFrameV2,
  type SpriteLooksV2,
  type SpriteManifestV2,
  type SpriteSheetV2,
  type SpriteStateMetaV2,
} from './types.ts';

const SHA256 = /^[a-f0-9]{64}$/;
const FACINGS = new Set<Facing>(['front', 'left', 'right']);
const MAX_LOOK_COUNT = 32;
const MAX_LOOK_FRAME_SIDE = 512;

/**
 * 多方向注视帧：来自图集里不参与 states 的 look 行（外部宠物 v2 第 9/10 行共 16 向）。
 * 矩形直接指向图集像素，角度 0°=正上、顺时针。
 */
export interface SingleAtlasLook {
  angle: number;
  x: number;
  y: number;
  w: number;
  h: number;
  source?: string;
  sha256?: string;
}

/** 向左移动帧（来自外部宠物 running-left 行）；矩形直接指向图集像素。 */
export interface SingleAtlasDirectionFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  source?: string;
  sha256?: string;
}

export interface SingleAtlasStateMeta extends SpriteStateMetaV2 {
  /** 该状态第一帧在整个 atlas.frames 数组中的下标。 */
  frameStart: number;
}

export interface SingleAtlasFrame {
  index: number;
  state: string;
  stateIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 外部直读图集可以省略；此时由 atlas.sha256 提供文件级完整性。 */
  sha256?: string;
  source?: string;
}

export interface SingleAtlasManifest {
  format: 'xpet-single-atlas';
  formatVersion: 1;
  generatedBy?: string;
  packId?: string;
  skinId?: string | null;
  atlas: {
    file: string;
    format: 'webp';
    lossless: boolean;
    /** 整张 WebP 文件的 sha256；直读外部格式时用它做文件级校验。 */
    sha256?: string;
    width: number;
    height: number;
    columns: number;
    rows: number;
    layout: 'packed' | 'state-rows';
    frameSize: { w: number; h: number };
    padding: number;
  };
  frameCount: number;
  states: Record<string, SingleAtlasStateMeta>;
  roles: Record<string, string>;
  frames: SingleAtlasFrame[];
  /** 可选：多方向注视帧；缺省表示该包不支持方向注视。 */
  looks?: SingleAtlasLook[];
  /** 可选：向左移动帧；缺省时运行时镜像 walk 帧。 */
  walkLeft?: SingleAtlasDirectionFrame[];
  source?: Record<string, unknown>;
}

const isNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const isPositiveInt = (v: unknown): v is number =>
  isNumber(v) && Number.isInteger(v) && v > 0;

function validateStateMeta(
  state: string,
  raw: unknown,
  expectedStates: Set<string>,
  issues: Issue[],
): void {
  const base = `states.${state}`;
  if (!isObject(raw)) {
    issues.push(issue(base, 'E_TYPE', '状态元数据必须是对象'));
    return;
  }
  if (!isNumber(raw.fps) || raw.fps <= 0) {
    issues.push(issue(`${base}.fps`, 'E_NUMBER', 'fps 必须是有限正数'));
  }
  if (typeof raw.loop !== 'boolean') issues.push(issue(`${base}.loop`, 'E_BOOL', 'loop 必须是布尔'));
  if (!isNumber(raw.priority)) {
    issues.push(issue(`${base}.priority`, 'E_NUMBER', 'priority 必须是有限数字'));
  }
  if (typeof raw.facing !== 'string' || !FACINGS.has(raw.facing as Facing)) {
    issues.push(issue(`${base}.facing`, 'E_FACING', 'facing 非法'));
  }
  if (!isPositiveInt(raw.frames)) {
    issues.push(issue(`${base}.frames`, 'E_NUMBER', 'frames 必须是正整数'));
  }
  if (!Number.isInteger(raw.frameStart) || (raw.frameStart as number) < 0) {
    issues.push(issue(`${base}.frameStart`, 'E_NUMBER', 'frameStart 必须是非负整数'));
  }
  if (raw.role !== undefined) {
    if (typeof raw.role !== 'string' || !(REQUIRED_ROLES as readonly string[]).includes(raw.role)) {
      issues.push(issue(`${base}.role`, 'E_ROLE', 'role 只能是 idle/move/drag/drop'));
    } else if (!expectedStates.has(state)) {
      issues.push(issue(base, 'E_STATE', '状态不在包内'));
    }
  }
  if (raw.facingMeasured !== undefined) {
    if (typeof raw.facingMeasured !== 'string' || !FACINGS.has(raw.facingMeasured as Facing)) {
      issues.push(issue(`${base}.facingMeasured`, 'E_FACING', 'facingMeasured 非法'));
    }
  }
  for (const key of ['tailBiasPx', 'moveSpeed'] as const) {
    if (raw[key] !== undefined && !isNumber(raw[key])) {
      issues.push(issue(`${base}.${key}`, 'E_NUMBER', `${key} 必须是数字`));
    }
  }
  if (raw.moveSpeed !== undefined && isNumber(raw.moveSpeed) && raw.moveSpeed <= 0) {
    issues.push(issue(`${base}.moveSpeed`, 'E_NUMBER', 'moveSpeed 必须是正数'));
  }
  if (raw.mirrorOnMove !== undefined && typeof raw.mirrorOnMove !== 'boolean') {
    issues.push(issue(`${base}.mirrorOnMove`, 'E_BOOL', 'mirrorOnMove 必须是布尔'));
  }
  if (raw.swim !== undefined) {
    const swim = raw.swim;
    if (!isObject(swim) || !isNumber(swim.stridePx) || !isNumber(swim.strokesPerLoop)) {
      issues.push(issue(`${base}.swim`, 'E_SWIM', 'swim 需要 stridePx/strokesPerLoop 数字'));
    }
  }
  validateFrameDurations(raw.frameDurationsMs, `${base}.frameDurationsMs`, issues);
}

function validateLooks(
  raw: unknown,
  atlasObj: Record<string, unknown> | null,
  issues: Issue[],
): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    issues.push(issue('looks', 'E_TYPE', 'looks 必须是数组'));
    return;
  }
  if (raw.length === 0) {
    issues.push(issue('looks', 'E_COUNT', 'looks 不能为空数组'));
    return;
  }
  if (raw.length > MAX_LOOK_COUNT) {
    issues.push(issue('looks', 'E_COUNT', `looks 不得超过 ${MAX_LOOK_COUNT} 项`));
  }
  const atlasWidth = atlasObj && isNumber(atlasObj.width) ? atlasObj.width : 0;
  const atlasHeight = atlasObj && isNumber(atlasObj.height) ? atlasObj.height : 0;
  const boundsKnown = atlasWidth > 0 && atlasHeight > 0;
  const seenAngles = new Set<number>();
  for (const [i, item] of raw.entries()) {
    const path = `looks[${i}]`;
    if (!isObject(item)) {
      issues.push(issue(path, 'E_TYPE', 'look 必须是对象'));
      continue;
    }
    const angle = item.angle;
    if (!isNumber(angle) || angle < 0 || angle >= 360) {
      issues.push(issue(`${path}.angle`, 'E_ANGLE', 'angle 必须是 [0,360) 内的有限数字'));
    } else if (seenAngles.has(angle)) {
      issues.push(issue(`${path}.angle`, 'E_ANGLE', `angle ${angle} 重复`));
    } else {
      seenAngles.add(angle);
    }
    const x = item.x;
    const y = item.y;
    const w = item.w;
    const h = item.h;
    if (
      !isNumber(x) || !isNumber(y) || !isNumber(w) || !isNumber(h) ||
      !Number.isInteger(x) || !Number.isInteger(y) ||
      !Number.isInteger(w) || !Number.isInteger(h)
    ) {
      issues.push(issue(path, 'E_RECT', 'x/y/w/h 必须是整数'));
    } else {
      if (x < 0 || y < 0) issues.push(issue(`${path}.x`, 'E_RECT', 'x/y 必须是非负整数'));
      if (w <= 0 || h <= 0) {
        issues.push(issue(`${path}.w`, 'E_FRAME_SIZE', 'w/h 必须是正整数'));
      } else if (w > MAX_LOOK_FRAME_SIDE || h > MAX_LOOK_FRAME_SIDE) {
        issues.push(issue(`${path}.w`, 'E_FRAME_SIZE', `w/h 不得超过 ${MAX_LOOK_FRAME_SIDE}`));
      } else if (boundsKnown && (x + w > atlasWidth || y + h > atlasHeight)) {
        issues.push(issue(path, 'E_RECT', 'look rect 不得越出图集'));
      }
    }
    if (item.sha256 !== undefined) {
      if (typeof item.sha256 !== 'string' || !SHA256.test(item.sha256)) {
        issues.push(issue(`${path}.sha256`, 'E_SHA', 'sha256 格式不对'));
      }
    }
    if (item.source !== undefined && typeof item.source !== 'string') {
      issues.push(issue(`${path}.source`, 'E_TYPE', 'source 必须是字符串'));
    }
  }
}

function validateDirectionFrames(
  raw: unknown,
  atlasObj: Record<string, unknown> | null,
  issues: Issue[],
): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    issues.push(issue('walkLeft', 'E_TYPE', 'walkLeft 必须是数组'));
    return;
  }
  if (raw.length === 0) {
    issues.push(issue('walkLeft', 'E_COUNT', 'walkLeft 不能为空数组'));
    return;
  }
  if (raw.length > MAX_LOOK_COUNT) {
    issues.push(issue('walkLeft', 'E_COUNT', `walkLeft 不得超过 ${MAX_LOOK_COUNT} 项`));
  }
  const atlasWidth = atlasObj && isNumber(atlasObj.width) ? atlasObj.width : 0;
  const atlasHeight = atlasObj && isNumber(atlasObj.height) ? atlasObj.height : 0;
  const boundsKnown = atlasWidth > 0 && atlasHeight > 0;
  for (const [i, item] of raw.entries()) {
    const path = `walkLeft[${i}]`;
    if (!isObject(item)) {
      issues.push(issue(path, 'E_TYPE', 'walkLeft 帧必须是对象'));
      continue;
    }
    const x = item.x;
    const y = item.y;
    const w = item.w;
    const h = item.h;
    if (
      !isNumber(x) || !isNumber(y) || !isNumber(w) || !isNumber(h) ||
      !Number.isInteger(x) || !Number.isInteger(y) ||
      !Number.isInteger(w) || !Number.isInteger(h)
    ) {
      issues.push(issue(path, 'E_RECT', 'x/y/w/h 必须是整数'));
    } else {
      if (x < 0 || y < 0) issues.push(issue(`${path}.x`, 'E_RECT', 'x/y 必须是非负整数'));
      if (w <= 0 || h <= 0) {
        issues.push(issue(`${path}.w`, 'E_FRAME_SIZE', 'w/h 必须是正整数'));
      } else if (w > MAX_LOOK_FRAME_SIDE || h > MAX_LOOK_FRAME_SIDE) {
        issues.push(issue(`${path}.w`, 'E_FRAME_SIZE', `w/h 不得超过 ${MAX_LOOK_FRAME_SIDE}`));
      } else if (boundsKnown && (x + w > atlasWidth || y + h > atlasHeight)) {
        issues.push(issue(path, 'E_RECT', 'walkLeft rect 不得越出图集'));
      }
    }
    if (item.sha256 !== undefined) {
      if (typeof item.sha256 !== 'string' || !SHA256.test(item.sha256)) {
        issues.push(issue(`${path}.sha256`, 'E_SHA', 'sha256 格式不对'));
      }
    }
    if (item.source !== undefined && typeof item.source !== 'string') {
      issues.push(issue(`${path}.source`, 'E_TYPE', 'source 必须是字符串'));
    }
  }
}

function validateRoles(
  raw: unknown,
  states: Set<string>,
  issues: Issue[],
  required = true,
): void {
  if (!isObject(raw)) {
    issues.push(issue('roles', 'E_ROLES', '必须是对象'));
    return;
  }
  if (required) {
    for (const role of REQUIRED_ROLES) {
      if (typeof raw[role] !== 'string' || !states.has(raw[role])) {
        issues.push(issue(`roles.${role}`, 'E_ROLE', '必须指向存在的状态'));
      }
    }
  }
  for (const [role, state] of Object.entries(raw)) {
    if (typeof state !== 'string' || !states.has(state)) {
      issues.push(issue(`roles.${role}`, 'E_ROLE', '必须指向存在的状态'));
    }
  }
}

/**
 * 校验单图集清单。纯函数、零 I/O；调用方负责确认 atlas.file 真实存在且尺寸一致。
 * frameSize 可以不是 256（例如外部宠物的 192×208），运行时按宽高比 fit 进画布。
 */
export function validateSingleAtlas(
  input: unknown,
  opts: {
    packId?: string;
    states: string[];
    allowSubset?: boolean;
    /** 资料片图集只包含新增状态，roles 由其 extension.json 继承自基础包。 */
    requireRoles?: boolean;
  },
): Validation<SingleAtlasManifest> {
  const issues: Issue[] = [];
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_TYPE', 'atlas.json 必须是对象')] };
  }
  if (input.format !== 'xpet-single-atlas') {
    issues.push(issue('format', 'E_VERSION', 'format 必须是 xpet-single-atlas'));
  }
  if (input.formatVersion !== 1) {
    issues.push(issue('formatVersion', 'E_VERSION', 'formatVersion 必须是 1'));
  }
  if (opts.packId !== undefined && input.packId !== opts.packId) {
    issues.push(issue('packId', 'E_ID', `必须与包 id ${opts.packId} 一致`));
  }
  if (input.skinId !== undefined && input.skinId !== null) {
    issues.push(issue('skinId', 'E_ID', 'pack 单图集不能声明 skinId'));
  }

  const atlas = input.atlas;
  const atlasObj = isObject(atlas) ? atlas : null;
  const frameSize = atlasObj && isObject(atlasObj.frameSize) ? atlasObj.frameSize : null;
  const frameW = frameSize && isNumber(frameSize.w) ? frameSize.w : 0;
  const frameH = frameSize && isNumber(frameSize.h) ? frameSize.h : 0;
  const imageSha = atlasObj && typeof atlasObj.sha256 === 'string' && SHA256.test(atlasObj.sha256)
    ? atlasObj.sha256
    : null;
  if (!isObject(atlas)) {
    issues.push(issue('atlas', 'E_TYPE', 'atlas 必须是对象'));
  } else {
    const base = 'atlas';
    if (atlas.file !== 'atlas.webp') {
      issues.push(issue(`${base}.file`, 'E_PATH', '必须固定为 atlas.webp'));
    }
    if (atlas.format !== 'webp') {
      issues.push(issue(`${base}.format`, 'E_FORMAT', '必须是 webp'));
    }
    if (typeof atlas.lossless !== 'boolean') {
      issues.push(issue(`${base}.lossless`, 'E_FORMAT', 'lossless 必须是布尔'));
    }
    if (atlas.sha256 !== undefined) {
      if (typeof atlas.sha256 !== 'string' || !SHA256.test(atlas.sha256)) {
        issues.push(issue(`${base}.sha256`, 'E_SHA', 'sha256 格式不对'));
      }
    }
    if (!isPositiveInt(atlas.width) || !isPositiveInt(atlas.height)) {
      issues.push(issue(base, 'E_SHEET_GEOMETRY', 'width/height 必须是正整数'));
    } else if (atlas.width > MAX_SHEET_SIDE || atlas.height > MAX_SHEET_SIDE) {
      issues.push(issue(base, 'E_SHEET_GEOMETRY', `单边不得超过 ${MAX_SHEET_SIDE}`));
    }
    if (!isPositiveInt(atlas.columns) || !isPositiveInt(atlas.rows)) {
      issues.push(issue(base, 'E_SHEET_GEOMETRY', 'columns/rows 必须是正整数'));
    }
    if (atlas.layout !== 'packed' && atlas.layout !== 'state-rows') {
      issues.push(issue(`${base}.layout`, 'E_TYPE', 'layout 必须是 packed 或 state-rows'));
    }
    if (
      !isObject(atlas.frameSize) ||
      !isPositiveInt(atlas.frameSize.w) ||
      !isPositiveInt(atlas.frameSize.h)
    ) {
      issues.push(issue(`${base}.frameSize`, 'E_FRAME_SIZE', '帧尺寸必须是正整数'));
    } else if (atlas.frameSize.w > 512 || atlas.frameSize.h > 512) {
      issues.push(issue(`${base}.frameSize`, 'E_FRAME_SIZE', '帧尺寸不得超过 512'));
    }
    if (atlas.padding !== 0) issues.push(issue(`${base}.padding`, 'E_PADDING', 'padding 必须是 0'));
    const frameGeometryOk =
      frameW > 0 &&
      frameH > 0 &&
      isPositiveInt(atlas.width) &&
      isPositiveInt(atlas.height) &&
      isPositiveInt(atlas.columns) &&
      isPositiveInt(atlas.rows) &&
      atlas.width === atlas.columns * frameW &&
      atlas.height === atlas.rows * frameH;
    if (!frameGeometryOk) {
      issues.push(
        issue(base, 'E_SHEET_GEOMETRY', 'width/height 必须等于 columns×frameSize.w / rows×frameSize.h'),
      );
    }
  }

  const expected = new Set(opts.states);
  const statesRaw = input.states;
  if (!isObject(statesRaw)) {
    issues.push(issue('states', 'E_TYPE', 'states 必须是对象'));
  } else {
    if (!opts.allowSubset) {
      for (const state of opts.states) {
        if (!Object.hasOwn(statesRaw, state)) {
          issues.push(issue(`states.${state}`, 'E_MISSING', '缺少状态'));
        }
      }
    }
    for (const state of Object.keys(statesRaw)) {
      if (!expected.has(state)) {
        issues.push(issue(`states.${state}`, 'E_STATE', '状态不在包内'));
      }
    }
    for (const [state, meta] of Object.entries(statesRaw)) {
      validateStateMeta(state, meta, expected, issues);
    }
  }

  const framesRaw = input.frames;
  const framesValid = Array.isArray(framesRaw);
  if (!framesValid) {
    issues.push(issue('frames', 'E_FRAMES', 'frames 必须是非空数组'));
  } else if (framesRaw.length === 0) {
    issues.push(issue('frames', 'E_FRAMES', 'frames 必须是非空数组'));
  }
  if (framesValid && framesRaw.length !== input.frameCount) {
    issues.push(issue('frameCount', 'E_COUNT', 'frameCount 必须等于 frames 长度'));
  }

  const frames = framesRaw as unknown[];
  if (framesValid && isObject(statesRaw)) {
    const atlasWidth = atlasObj && isNumber(atlasObj.width) ? atlasObj.width : 0;
    const atlasHeight = atlasObj && isNumber(atlasObj.height) ? atlasObj.height : 0;
    const frameGeometryOk = atlasObj
      && isNumber(atlasObj.width)
      && isNumber(atlasObj.height)
      && atlasObj.width === Number(atlasObj.columns) * frameW
      && atlasObj.height === Number(atlasObj.rows) * frameH;
    const perState: Record<string, number> = {};
    for (const [i, raw] of frames.entries()) {
      const path = `frames[${i}]`;
      if (!isObject(raw)) {
        issues.push(issue(path, 'E_TYPE', '帧必须是对象'));
        continue;
      }
      const state = raw.state;
      if (typeof state !== 'string' || !expected.has(state)) {
        issues.push(issue(`${path}.state`, 'E_STATE', '必须指向包内状态'));
        continue;
      }
      const expectedLocal = perState[state] ?? 0;
      if (raw.stateIndex !== expectedLocal) {
        issues.push(issue(`${path}.stateIndex`, 'E_INDEX', `必须等于 ${expectedLocal}`));
      }
      perState[state] = expectedLocal + 1;
      if (raw.index !== i) {
        issues.push(issue(`${path}.index`, 'E_INDEX', `必须等于数组下标 ${i}`));
      }
      if (raw.w !== frameW || raw.h !== frameH) {
        issues.push(issue(path, 'E_FRAME_SIZE', `帧尺寸必须是 ${frameW}×${frameH}`));
      }
      if (!isNumber(raw.x) || !isNumber(raw.y)) {
        issues.push(issue(`${path}.x`, 'E_RECT', '帧坐标必须是有限数字'));
      } else if (
        raw.x < 0 ||
        raw.y < 0 ||
        raw.x % frameW !== 0 ||
        raw.y % frameH !== 0
      ) {
        issues.push(issue(path, 'E_RECT', `坐标必须非负并对齐帧网格 ${frameW}×${frameH}`));
      } else if (
        atlasObj &&
        frameGeometryOk &&
        (raw.x + frameW > atlasWidth || raw.y + frameH > atlasHeight)
      ) {
        issues.push(issue(path, 'E_RECT', '帧不得越出图集'));
      }
      if (raw.sha256 !== undefined) {
        if (typeof raw.sha256 !== 'string' || !SHA256.test(raw.sha256)) {
          issues.push(issue(`${path}.sha256`, 'E_SHA', 'sha256 格式不对'));
        }
      } else if (!imageSha) {
        issues.push(issue(`${path}.sha256`, 'E_SHA', '帧缺少 sha256，且 atlas 没有整图 sha256'));
      }
      if (raw.source !== undefined && typeof raw.source !== 'string') {
        issues.push(issue(`${path}.source`, 'E_TYPE', 'source 必须是字符串'));
      }
    }
    for (const [state, meta] of Object.entries(statesRaw)) {
      if (!isObject(meta)) continue;
      if (meta.frames !== perState[state]) {
        issues.push(issue(`states.${state}.frames`, 'E_COUNT', '与 frames 中该状态的帧数不一致'));
      }
      if (
        Array.isArray(meta.frameDurationsMs) &&
        perState[state] !== undefined &&
        meta.frameDurationsMs.length !== perState[state]
      ) {
        issues.push(
          issue(`states.${state}.frameDurationsMs`, 'E_COUNT', '长度必须等于该状态帧数'),
        );
      }
      if (meta.frameStart !== undefined && isNumber(meta.frameStart)) {
        const first = frames.find((f) => isObject(f) && f.state === state);
        const firstIndex = frames.indexOf(first);
        if (meta.frameStart !== firstIndex) {
          issues.push(issue(`states.${state}.frameStart`, 'E_INDEX', '必须等于该状态第一帧的全局下标'));
        }
      }
    }
    for (const state of Object.keys(perState)) {
      if (!Object.hasOwn(statesRaw, state)) {
        issues.push(issue(`states.${state}`, 'E_MISSING', 'frames 引用了未声明的状态'));
      }
    }
  }

  validateLooks(input.looks, atlasObj, issues);
  validateDirectionFrames(input.walkLeft, atlasObj, issues);
  validateRoles(input.roles, expected, issues, opts.requireRoles !== false);
  return issues.length === 0
    ? { ok: true, value: input as unknown as SingleAtlasManifest }
    : { ok: false, issues };
}

/**
 * 把单图集清单转成运行时一直使用的 v2 形状：
 * 每个状态仍有一份 sheet 视图，但共享同一张 atlas 文件与同一个 asset 键。
 * `asset` 只用于渲染器复用整张图，不改变 v2 的旧文件语义。
 */
export function singleAtlasToSpriteManifest(
  manifest: SingleAtlasManifest,
  opts: { assetKey?: string } = {},
): SpriteManifestV2 {
  const byState = new Map<string, SpriteFrameV2[]>();
  for (const frame of manifest.frames) {
    const list = byState.get(frame.state) ?? [];
    list.push({
      index: frame.stateIndex,
      source: frame.source,
      // 外部直读（如外部宠物）没有单帧 RGBA 摘要，运行时也不需要它；
      // 用整包/整图 sha 占位仅用于保持内部 v2 视图的类型，不作为帧级校验。
      sha256: frame.sha256 ?? manifest.atlas.sha256 ?? '',
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
    });
    byState.set(frame.state, list);
  }
  const sheets: Record<string, SpriteSheetV2> = {};
  const states: Record<string, SpriteStateMetaV2> = {};
  const asset = opts.assetKey ?? `single-atlas:${manifest.atlas.file}`;
  for (const [state, meta] of Object.entries(manifest.states)) {
    sheets[state] = {
      file: manifest.atlas.file,
      width: manifest.atlas.width,
      height: manifest.atlas.height,
      columns: manifest.atlas.columns,
      rows: manifest.atlas.rows,
      asset,
      frames: byState.get(state) ?? [],
    };
    const { frameStart: _frameStart, ...stateMeta } = meta;
    states[state] = stateMeta;
  }
  // 多方向注视帧与 states 共用同一张图集/asset 键：运行时只解码一次整图。
  const looks: SpriteLooksV2 | undefined =
    Array.isArray(manifest.looks) && manifest.looks.length
      ? {
          file: manifest.atlas.file,
          asset,
          frames: manifest.looks.map((look) => ({
            angle: look.angle,
            x: look.x,
            y: look.y,
            w: look.w,
            h: look.h,
          })),
        }
      : undefined;
  const walkLeft = Array.isArray(manifest.walkLeft) && manifest.walkLeft.length
    ? {
        file: manifest.atlas.file,
        asset,
        frames: manifest.walkLeft.map((frame) => ({
          x: frame.x,
          y: frame.y,
          w: frame.w,
          h: frame.h,
        })),
      }
    : undefined;
  return {
    schemaVersion: 2,
    generatedBy: manifest.generatedBy ?? 'single-atlas',
    frameSize: { ...manifest.atlas.frameSize },
    padding: manifest.atlas.padding,
    // 沿用 v2 的“每状态 sheet 10 列”语义，保证皮肤/扩展的跨包几何校验仍通过。
    columns: SHEET_COLUMNS,
    sheetFormat: 'png',
    sheets,
    states,
    roles: { ...manifest.roles },
    ...(looks ? { looks } : {}),
    ...(walkLeft ? { walkLeft } : {}),
  };
}
