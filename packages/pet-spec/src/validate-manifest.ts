import { issue, type Issue, type Validation } from './errors.ts';
import { isFacing, isObject, isSafeRelativePath } from './guards.ts';
import { validateFrameDurations } from './frame-durations.ts';
import {
  MAX_SHEET_SIDE,
  MAX_STATE_FRAMES,
  PACK_ID_PATTERN,
  REQUIRED_ROLES,
  SHEET_COLUMNS,
  type SpriteManifestV2,
} from './types.ts';

const SHA256 = /^[a-f0-9]{64}$/;
const FRAME_SIZE = 256;
const SHEET_WIDTH = SHEET_COLUMNS * FRAME_SIZE;
const REQUIRED_ROLE_SET = new Set<string>(REQUIRED_ROLES);

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const isPositiveInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0;

/** 单个 sheet 的扫描结果：帧总数，以及 frames 是否结构合法（用于决定能否核对 source.frameCount）。 */
interface SheetScan {
  frameCount: number;
  framesValid: boolean;
}

function validateSheet(
  state: string,
  raw: Record<string, unknown>,
  meta: unknown,
  issues: Issue[],
): SheetScan {
  const base = `sheets.${state}`;
  // sheet 文件相对 sprites/ 目录、单段文件名（loader 以 sprites/<file> 拼路径）。
  if (
    typeof raw.file !== 'string' ||
    !isSafeRelativePath(raw.file) ||
    raw.file.includes('/') ||
    !/\.(png|webp)$/i.test(raw.file)
  ) {
    issues.push(issue(`${base}.file`, 'E_PATH', '必须是 sprites/ 下的单段 .png 或 .webp 文件名'));
  }

  const width = isFiniteNumber(raw.width) ? raw.width : undefined;
  const height = isFiniteNumber(raw.height) ? raw.height : undefined;
  const rows = isPositiveInt(raw.rows) ? raw.rows : undefined;

  if (raw.columns !== SHEET_COLUMNS) {
    issues.push(issue(`${base}.columns`, 'E_COLUMNS', `必须为 ${SHEET_COLUMNS}`));
  }
  // width 只可能是固定值，不再单独做 8192 上限判断。
  if (width === undefined) {
    issues.push(issue(`${base}.width`, 'E_SHEET_GEOMETRY', 'width 必须是有限数字'));
  } else if (width !== SHEET_WIDTH) {
    issues.push(issue(`${base}.width`, 'E_SHEET_GEOMETRY', `必须为 ${SHEET_WIDTH}`));
  }
  if (rows === undefined) {
    issues.push(issue(`${base}.rows`, 'E_ROWS', '必须是正整数'));
  }
  if (height === undefined) {
    issues.push(issue(`${base}.height`, 'E_SHEET_GEOMETRY', 'height 必须是有限数字'));
  } else if (rows !== undefined && height !== rows * FRAME_SIZE) {
    issues.push(issue(`${base}.height`, 'E_SHEET_GEOMETRY', '必须为 rows×256'));
  } else if (height > MAX_SHEET_SIDE) {
    issues.push(issue(`${base}.height`, 'E_SHEET_GEOMETRY', `不得超过 ${MAX_SHEET_SIDE}`));
  }
  // 只有宽高都确实合法时才做逐帧包含性检查，避免几何错误级联成每帧一条 E_RECT。
  const geometryOk = width === SHEET_WIDTH && height !== undefined && rows !== undefined && height === rows * FRAME_SIZE;

  const frames = raw.frames;
  if (!Array.isArray(frames) || frames.length === 0) {
    issues.push(issue(`${base}.frames`, 'E_FRAMES', '必须是非空数组'));
    return { frameCount: 0, framesValid: false };
  }
  // 帧数上限优先；两者同时超限时只报更根本的 E_FRAME_COUNT，避免重复诊断。
  if (frames.length > MAX_STATE_FRAMES) {
    issues.push(issue(`${base}.frames`, 'E_FRAME_COUNT', `超过 ${MAX_STATE_FRAMES} 帧上限`));
  } else if (rows !== undefined && frames.length > rows * SHEET_COLUMNS) {
    issues.push(issue(`${base}.frames`, 'E_CAPACITY', '帧数超过 rows×columns 容量'));
  }

  let framesValid = true;
  for (const [i, f] of frames.entries()) {
    const path = `${base}.frames[${i}]`;
    if (!isObject(f)) {
      issues.push(issue(path, 'E_TYPE', '帧必须是对象'));
      framesValid = false;
      continue;
    }
    if (f.index !== i) {
      issues.push(issue(`${path}.index`, 'E_INDEX', `必须等于数组下标 ${i}`));
    }
    if (f.w !== FRAME_SIZE || f.h !== FRAME_SIZE) {
      issues.push(issue(path, 'E_FRAME_SIZE', '帧尺寸必须是 256×256'));
    }
    if (!isFiniteNumber(f.x) || !isFiniteNumber(f.y)) {
      issues.push(issue(path, 'E_RECT', '帧坐标必须是有限数字'));
    } else if (
      f.x < 0 ||
      f.y < 0 ||
      f.x % FRAME_SIZE !== 0 ||
      f.y % FRAME_SIZE !== 0 ||
      f.x / FRAME_SIZE >= SHEET_COLUMNS
    ) {
      issues.push(issue(path, 'E_RECT', '坐标必须非负、对齐 256 网格，且不超过 10 列/sheet 边界'));
    } else if (
      geometryOk &&
      width !== undefined &&
      height !== undefined &&
      (f.x + FRAME_SIZE > width || f.y + FRAME_SIZE > height)
    ) {
      issues.push(issue(path, 'E_RECT', '帧 rect 不得越出 sheet'));
    }
    if (typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) {
      issues.push(issue(`${path}.sha256`, 'E_SHA', 'sha256 格式不对'));
    }
    if (f.source !== undefined && typeof f.source !== 'string') {
      issues.push(issue(`${path}.source`, 'E_TYPE', 'source 必须是字符串'));
    }
    const structural =
      isFiniteNumber(f.index) &&
      isFiniteNumber(f.x) &&
      isFiniteNumber(f.y) &&
      isFiniteNumber(f.w) &&
      isFiniteNumber(f.h) &&
      typeof f.sha256 === 'string' &&
      SHA256.test(f.sha256) &&
      (f.source === undefined || typeof f.source === 'string');
    if (!structural) framesValid = false;
  }

  if (isObject(meta) && meta.frames !== frames.length) {
    issues.push(issue(`states.${state}.frames`, 'E_COUNT', '与 sheets 帧数不一致'));
  }
  return { frameCount: frames.length, framesValid };
}

function validateStateMeta(
  state: string,
  raw: Record<string, unknown>,
  issues: Issue[],
  frameCount?: number,
): void {
  const base = `states.${state}`;
  if (!isFiniteNumber(raw.fps) || raw.fps <= 0) {
    issues.push(issue(`${base}.fps`, 'E_NUMBER', 'fps 必须是有限正数'));
  }
  if (typeof raw.loop !== 'boolean') issues.push(issue(`${base}.loop`, 'E_BOOL', 'loop 必须是布尔'));
  if (!isFiniteNumber(raw.priority)) {
    issues.push(issue(`${base}.priority`, 'E_NUMBER', '必须是有限数字'));
  }
  if (!isFacing(raw.facing)) issues.push(issue(`${base}.facing`, 'E_FACING', 'facing 非法'));
  // state.role 当前只约定为字符串，不限制枚举（非必填状态可写任意角色名）。
  if (raw.role !== undefined && typeof raw.role !== 'string') {
    issues.push(issue(`${base}.role`, 'E_ROLE', 'role 必须是字符串'));
  }
  if (raw.facingMeasured !== undefined && !isFacing(raw.facingMeasured)) {
    issues.push(issue(`${base}.facingMeasured`, 'E_FACING', 'facingMeasured 非法'));
  }
  if (raw.tailBiasPx !== undefined && !isFiniteNumber(raw.tailBiasPx)) {
    issues.push(issue(`${base}.tailBiasPx`, 'E_NUMBER', 'tailBiasPx 必须是有限数字'));
  }
  if (raw.mirrorOnMove !== undefined && typeof raw.mirrorOnMove !== 'boolean') {
    issues.push(issue(`${base}.mirrorOnMove`, 'E_BOOL', 'mirrorOnMove 必须是布尔'));
  }
  if (raw.moveSpeed !== undefined && (!isFiniteNumber(raw.moveSpeed) || raw.moveSpeed <= 0)) {
    issues.push(issue(`${base}.moveSpeed`, 'E_NUMBER', 'moveSpeed 必须是有限正数'));
  }
  if (raw.swim !== undefined) {
    const swim = raw.swim;
    if (
      !isObject(swim) ||
      !isFiniteNumber(swim.stridePx) ||
      !isFiniteNumber(swim.strokesPerLoop)
    ) {
      issues.push(issue(`${base}.swim`, 'E_SWIM', 'swim 需要 stridePx/strokesPerLoop 数字'));
    }
  }
  validateFrameDurations(raw.frameDurationsMs, `${base}.frameDurationsMs`, issues, { frameCount });
}

function validateRoles(roles: unknown, expected: Set<string>, issues: Issue[]): void {
  if (!isObject(roles)) {
    issues.push(issue('roles', 'E_ROLES', '必须是对象'));
    return;
  }
  for (const role of REQUIRED_ROLES) {
    const target = roles[role];
    if (typeof target !== 'string' || !expected.has(target)) {
      issues.push(issue(`roles.${role}`, 'E_ROLE', '必须指向存在的状态'));
    }
  }
  for (const [role, target] of Object.entries(roles)) {
    // 必填角色已在上一轮校验，跳过以免同一角色重复报错。
    if (REQUIRED_ROLE_SET.has(role)) continue;
    if (typeof target !== 'string' || !expected.has(target)) {
      issues.push(issue(`roles.${role}`, 'E_ROLE', '必须指向存在的状态'));
    }
  }
}

function validateSource(
  source: unknown,
  totalFrames: number,
  framesValid: boolean,
  issues: Issue[],
): void {
  if (!isObject(source)) {
    issues.push(issue('source', 'E_TYPE', '必须是对象'));
    return;
  }
  if (typeof source.digest !== 'string' || !SHA256.test(source.digest)) {
    issues.push(issue('source.digest', 'E_SHA', '必须是 sha256'));
  }
  if (!isFiniteNumber(source.frameCount)) {
    issues.push(issue('source.frameCount', 'E_NUMBER', '必须是数字'));
  } else if (framesValid && source.frameCount !== totalFrames) {
    issues.push(issue('source.frameCount', 'E_FRAME_COUNT', `必须等于实际帧数 ${totalFrames}`));
  }
  if (source.packId !== undefined && (typeof source.packId !== 'string' || !PACK_ID_PATTERN.test(source.packId))) {
    issues.push(issue('source.packId', 'E_ID', '必须是合法包 id'));
  }
  if (
    source.configVersion !== undefined &&
    (typeof source.configVersion !== 'number' || !Number.isInteger(source.configVersion) || source.configVersion < 1)
  ) {
    issues.push(issue('source.configVersion', 'E_INT', '必须是 >=1 的整数'));
  }
  if (source.profileFile !== undefined && (typeof source.profileFile !== 'string' || !isSafeRelativePath(source.profileFile))) {
    issues.push(issue('source.profileFile', 'E_PATH', '必须是包内相对路径'));
  }
  if (
    source.movingStates !== undefined &&
    (!Array.isArray(source.movingStates) || source.movingStates.some((s) => typeof s !== 'string'))
  ) {
    issues.push(issue('source.movingStates', 'E_TYPE', '必须是字符串数组'));
  }
}

export function validateSpriteManifestV2(
  input: unknown,
  opts: { states: string[]; allowSubset?: boolean },
): Validation<SpriteManifestV2> {
  const issues: Issue[] = [];
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_TYPE', 'manifest 必须是对象')] };
  }
  if (input.schemaVersion !== 2) issues.push(issue('schemaVersion', 'E_VERSION', '必须是 2'));
  if (input.generatedBy !== undefined && typeof input.generatedBy !== 'string') {
    issues.push(issue('generatedBy', 'E_TYPE', '必须是字符串'));
  }
  const frameSize = input.frameSize;
  if (!isObject(frameSize) || frameSize.w !== FRAME_SIZE || frameSize.h !== FRAME_SIZE) {
    issues.push(issue('frameSize', 'E_FRAME_SIZE', '必须是 256×256'));
  }
  if (input.padding !== 0) issues.push(issue('padding', 'E_PADDING', 'v2 固定为 0'));
  if (input.columns !== SHEET_COLUMNS) {
    issues.push(issue('columns', 'E_COLUMNS', `v2 固定为 ${SHEET_COLUMNS} 列`));
  }
  if (input.sheetFormat !== 'png') issues.push(issue('sheetFormat', 'E_FORMAT', '必须是 png'));

  const sheets = isObject(input.sheets) ? input.sheets : undefined;
  const states = isObject(input.states) ? input.states : undefined;
  if (sheets === undefined) issues.push(issue('sheets', 'E_TYPE', '必须是对象'));
  if (states === undefined) issues.push(issue('states', 'E_TYPE', '必须是对象'));

  const sheetKeys = sheets ? Object.keys(sheets) : [];
  const stateKeys = states ? Object.keys(states) : [];
  const expected = new Set(opts.states);

  for (const key of sheetKeys) {
    if (!expected.has(key)) issues.push(issue(`sheets.${key}`, 'E_STATE', '状态不在 pack.animations 中'));
  }
  for (const key of stateKeys) {
    if (!expected.has(key)) issues.push(issue(`states.${key}`, 'E_STATE', '状态不在 pack.animations 中'));
  }
  if (!opts.allowSubset) {
    for (const key of expected) {
      if (!sheetKeys.includes(key)) issues.push(issue(`sheets.${key}`, 'E_MISSING', '缺少状态'));
      if (!stateKeys.includes(key)) issues.push(issue(`states.${key}`, 'E_MISSING', '缺少状态'));
    }
  } else {
    for (const key of sheetKeys) {
      if (!stateKeys.includes(key)) issues.push(issue(`states.${key}`, 'E_MISSING', '缺少状态'));
    }
    for (const key of stateKeys) {
      if (!sheetKeys.includes(key)) issues.push(issue(`sheets.${key}`, 'E_MISSING', '缺少状态'));
    }
  }

  let totalFrames = 0;
  let framesValid = sheets !== undefined;
  for (const [state, raw] of Object.entries(sheets ?? {})) {
    if (!isObject(raw)) {
      issues.push(issue(`sheets.${state}`, 'E_TYPE', '必须是对象'));
      framesValid = false;
      continue;
    }
    // 用 hasOwn 查表，避免 __proto__/constructor 之类的原型属性被当成状态元数据。
    const meta = states !== undefined && Object.hasOwn(states, state) ? states[state] : undefined;
    const scan = validateSheet(state, raw, meta, issues);
    totalFrames += scan.frameCount;
    if (!scan.framesValid) framesValid = false;
  }

  for (const [state, raw] of Object.entries(states ?? {})) {
    if (!isObject(raw)) {
      issues.push(issue(`states.${state}`, 'E_TYPE', '必须是对象'));
      continue;
    }
    const sheet = sheets !== undefined && Object.hasOwn(sheets, state) ? sheets[state] : undefined;
    const frameCount = isObject(sheet) && Array.isArray(sheet.frames) ? sheet.frames.length : undefined;
    validateStateMeta(state, raw, issues, frameCount);
  }

  validateRoles(input.roles, expected, issues);

  if (input.source !== undefined) {
    validateSource(input.source, totalFrames, framesValid, issues);
  }

  return issues.length === 0
    ? { ok: true, value: input as unknown as SpriteManifestV2 }
    : { ok: false, issues };
}
