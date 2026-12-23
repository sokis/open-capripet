import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { Facing, PetState } from '@xpet/contracts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PACK_ID_PATTERN,
  PackSpecError,
  RESERVED_PACK_IDS,
  issue,
  type SingleAtlasLook,
  type SingleAtlasManifest,
  type SpriteStateMetaV2,
} from '@xpet/pet-spec';
import { importPack } from './importer.ts';
import { readPngHeader, type LoadedPack } from './loader.ts';
import { resolveInside } from './paths.ts';

export const EXTERNAL_CELL = { w: 192, h: 208 } as const;
export const EXTERNAL_SHEET = {
  1: { width: 1536, height: 1872, rows: 9 },
  2: { width: 1536, height: 2288, rows: 11 },
} as const;

const SHA256 = /^[a-f0-9]{64}$/;
// 外部宠物固定动作行的帧时长（ms），来自外部宠物图集规范。
const ROW_DURATIONS: Record<string, number[]> = {
  idle: [280, 110, 110, 140, 140, 320],
  'running-right': [120, 120, 120, 120, 120, 120, 120, 220],
  'running-left': [120, 120, 120, 120, 120, 120, 120, 220],
  waving: [140, 140, 140, 280],
  jumping: [140, 140, 140, 140, 280],
  failed: [140, 140, 140, 140, 140, 140, 140, 240],
  waiting: [150, 150, 150, 150, 150, 260],
  running: [120, 120, 120, 120, 120, 220],
  review: [150, 150, 150, 150, 150, 280],
};

const ROW_INDEX = {
  idle: 0,
  'running-right': 1,
  'running-left': 2,
  waving: 3,
  jumping: 4,
  failed: 5,
  waiting: 6,
  running: 7,
  review: 8,
  lookA: 9,
  lookB: 10,
} as const;

const USED_COLUMNS: Record<string, number> = {
  idle: 6,
  'running-right': 8,
  'running-left': 8,
  waving: 4,
  jumping: 5,
  failed: 8,
  waiting: 6,
  running: 6,
  review: 6,
};

// 外部宠物 v2 图集第 9/10 行是 16 个顺时针注视方向（0°=正上，每档 22.5°）：
// 行 9 列 0..7 = 0°..157.5°，行 10 列 0..7 = 180°..337.5°。
const LOOK_ANGLES = [
  0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5,
  180, 202.5, 225, 247.5, 270, 292.5, 315, 337.5,
] as const;

interface ExternalPetJson {
  id?: unknown;
  displayName?: unknown;
  description?: unknown;
  spriteVersionNumber?: unknown;
  spritesheetPath?: unknown;
}

interface StateRecipe {
  state: PetState;
  row: number;
  columns: number[];
  fps: number;
  loop: boolean;
  priority: number;
  facing: Facing;
  role?: 'idle' | 'move' | 'drag' | 'drop';
  next?: PetState;
  mirrorOnMove?: boolean;
  moveSpeed?: number;
  repeat?: number;
  /** 逐帧时长取自哪一行（缺省表示该状态保持平均 fps）。 */
  durationRow?: string;
}

const avgFps = (row: string): number => {
  const durations = ROW_DURATIONS[row] ?? [];
  const average = durations.reduce((sum, n) => sum + n, 0) / Math.max(1, durations.length);
  return Math.max(1, Math.round(1000 / average));
};

const rowCols = (row: string): number[] =>
  Array.from({ length: USED_COLUMNS[row] ?? 0 }, (_, i) => i);

/** 外部宠物动作行 → 小羯状态。行号与列数来自外部宠物图集规范 v1/v2。 */
function stateRecipes(version: 1 | 2): StateRecipe[] {
  const idle = rowCols('idle');
  const right = rowCols('running-right');
  const failed = rowCols('failed');
  const jumping = rowCols('jumping');
  const waiting = rowCols('waiting');
  const review = rowCols('review');
  const lookRight = version === 2 ? { row: ROW_INDEX.lookA, cols: [4] } : { row: ROW_INDEX.idle, cols: [0] };
  const lookLeft = version === 2 ? { row: ROW_INDEX.lookB, cols: [4] } : { row: ROW_INDEX.idle, cols: [0] };
  return [
    { state: 'idle', row: ROW_INDEX.idle, columns: idle, fps: avgFps('idle'), loop: true, priority: 0, facing: 'front', role: 'idle', durationRow: 'idle' },
    { state: 'walk', row: ROW_INDEX['running-right'], columns: right, fps: avgFps('running-right'), loop: true, priority: 1, facing: 'right', role: 'move', mirrorOnMove: true, moveSpeed: 48 },
    { state: 'drag', row: ROW_INDEX.failed, columns: failed, fps: avgFps('failed'), loop: true, priority: 8, facing: 'front', role: 'drag', durationRow: 'failed' },
    { state: 'drop', row: ROW_INDEX.jumping, columns: jumping, fps: avgFps('jumping'), loop: false, priority: 9, facing: 'front', role: 'drop', next: 'idle', durationRow: 'jumping' },
    { state: 'sleep', row: ROW_INDEX.idle, columns: idle, fps: 2, loop: true, priority: -1, facing: 'front' },
    { state: 'greet', row: ROW_INDEX.waving, columns: rowCols('waving'), fps: avgFps('waving'), loop: false, priority: 7, facing: 'front', next: 'idle', durationRow: 'waving' },
    { state: 'interact', row: ROW_INDEX.review, columns: review, fps: avgFps('review'), loop: false, priority: 6, facing: 'front', next: 'idle', durationRow: 'review' },
    { state: 'crouch', row: ROW_INDEX.waiting, columns: waiting, fps: avgFps('waiting'), loop: false, priority: 3, facing: 'front', next: 'idle', durationRow: 'waiting' },
    { state: 'cheer', row: ROW_INDEX.jumping, columns: jumping, fps: avgFps('jumping'), loop: false, priority: 3, facing: 'front', next: 'idle', durationRow: 'jumping' },
    { state: 'land', row: ROW_INDEX.jumping, columns: jumping, fps: avgFps('jumping'), loop: false, priority: 3, facing: 'front', next: 'idle', durationRow: 'jumping' },
    { state: 'look_left', row: lookLeft.row, columns: lookLeft.cols, fps: 8, loop: false, priority: 2, facing: 'front', next: 'idle', repeat: 4 },
    { state: 'look_right', row: lookRight.row, columns: lookRight.cols, fps: 8, loop: false, priority: 2, facing: 'front', next: 'idle', repeat: 4 },
    // 16 帧 = 两个 8 帧跑步循环；按 12fps 播（约 1.33s）才和真实步幅/速度对得上，
    // 详见运行时 frame-quality.js 的外部步态校准。
    { state: 'dash', row: ROW_INDEX['running-right'], columns: right, fps: 12, loop: false, priority: 4, facing: 'right', next: 'walk', mirrorOnMove: true, moveSpeed: 210, repeat: 2 },
    { state: 'working', row: ROW_INDEX.running, columns: rowCols('running'), fps: avgFps('running'), loop: true, priority: 4, facing: 'front', durationRow: 'running' },
    { state: 'waiting', row: ROW_INDEX.waiting, columns: waiting, fps: avgFps('waiting'), loop: true, priority: 4, facing: 'front', durationRow: 'waiting' },
    { state: 'review', row: ROW_INDEX.review, columns: review, fps: avgFps('review'), loop: true, priority: 4, facing: 'front', durationRow: 'review' },
    { state: 'failed', row: ROW_INDEX.failed, columns: failed, fps: avgFps('failed'), loop: true, priority: 4, facing: 'front', durationRow: 'failed' },
  ];
}

/** v2 专属：第 9/10 行的 16 向 look 单元格（0°=正上，顺时针）。 */
function externalLooks(): SingleAtlasLook[] {
  return LOOK_ANGLES.map((angle, i) => ({
    angle,
    x: (i % 8) * EXTERNAL_CELL.w,
    y: (i < 8 ? ROW_INDEX.lookA : ROW_INDEX.lookB) * EXTERNAL_CELL.h,
    w: EXTERNAL_CELL.w,
    h: EXTERNAL_CELL.h,
  }));
}

export function isExternalPetDir(sourceDir: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(sourceDir, 'pet.json'), 'utf8')) as ExternalPetJson;
    return typeof raw === 'object' && raw !== null
      && typeof raw.id === 'string'
      && typeof raw.spritesheetPath === 'string';
  } catch {
    return false;
  }
}

function isWebpLossless(buf: Buffer): boolean {
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (fourcc === 'VP8L') return true;
    if (fourcc === 'VP8 ') return false;
    if (fourcc !== 'VP8X' && fourcc !== 'ALPH' && fourcc !== 'EXIF' && fourcc !== 'XMP ' && fourcc !== 'ICCP') {
      return false;
    }
    offset += 8 + size + (size & 1);
  }
  return false;
}

function slugify(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleaned.length >= 2) return cleaned;
  return 'external-pet';
}

function compactId(base: string, raw: string): string {
  if (base.length <= 32) return base;
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 6);
  return `${base.slice(0, 25).replace(/-+$/g, '')}-${hash}`;
}

function chooseId(sourceId: string, destRoot: string, reserved: Set<string>): string {
  const clean = compactId(slugify(sourceId), sourceId);
  let root = clean;
  if (reserved.has(root) || existsSync(join(destRoot, root, 'pack.json'))) {
    let n = 2;
    for (;;) {
      const suffix = `-${n}`;
      const stem = root.slice(0, 32 - suffix.length).replace(/-+$/g, '') || 'external-pet';
      const candidate = `${stem}${suffix}`;
      if (!reserved.has(candidate) && !existsSync(join(destRoot, candidate, 'pack.json'))) {
        root = candidate;
        break;
      }
      n += 1;
    }
  }
  if (!PACK_ID_PATTERN.test(root)) {
    throw new PackSpecError([issue('id', 'E_ID', `无法生成合法包 id：${root}`)]);
  }
  return root;
}

export interface ImportExternalResult {
  loaded: LoadedPack;
  id: string;
  name: string;
  states: string[];
  source: {
    sourceId: string;
    version: 1 | 2;
    author?: string;
    license?: string;
    sourceUrl?: string;
  };
}

/**
 * 把一只外部宠物（pet.json + spritesheet.webp）导入成小羯原生包。
 * 图片本身不重编码：原样复制为 sprites/atlas.webp，帧尺寸保留 192×208，
 * 运行时在绘制时按宽高比 fit 进 256 画布。状态映射见 stateRecipes()。
 */
export function importExternalPack(opts: {
  sourceDir: string;
  destRoot: string;
  reservedIds?: readonly string[];
}): ImportExternalResult {
  const sourceDir = opts.sourceDir;
  if (!isExternalPetDir(sourceDir)) {
    throw new PackSpecError([issue('', 'E_EXTERNAL_PET', '不是外部宠物目录（缺少 pet.json/spritesheetPath）')]);
  }
  let pet: ExternalPetJson;
  try {
    pet = JSON.parse(readFileSync(join(sourceDir, 'pet.json'), 'utf8')) as ExternalPetJson;
  } catch (error) {
    throw new PackSpecError([issue('pet.json', 'E_JSON', `无法解析：${(error as Error).message}`)]);
  }
  if (typeof pet.id !== 'string' || !pet.id) {
    throw new PackSpecError([issue('pet.json.id', 'E_ID', 'id 必须是非空字符串')]);
  }
  if (typeof pet.spritesheetPath !== 'string' || !pet.spritesheetPath.toLowerCase().endsWith('.webp')) {
    throw new PackSpecError([issue('pet.json.spritesheetPath', 'E_EXTERNAL_SHEET', '必须是 .webp 文件')]);
  }
  const version = pet.spriteVersionNumber === undefined || pet.spriteVersionNumber === 1
    ? 1
    : pet.spriteVersionNumber === 2 ? 2 : null;
  if (version === null) {
    throw new PackSpecError([issue('pet.json.spriteVersionNumber', 'E_EXTERNAL_VERSION', '只支持 1 或 2')]);
  }
  const sheetAbs = resolveInside(sourceDir, pet.spritesheetPath);
  if (!existsSync(sheetAbs)) {
    throw new PackSpecError([issue('pet.json.spritesheetPath', 'E_EXTERNAL_SHEET', `找不到 ${pet.spritesheetPath}`)]);
  }
  const sheetBytes = readFileSync(sheetAbs);
  const sheetSha = createHash('sha256').update(sheetBytes).digest('hex');
  const header = readPngHeader(sheetAbs, pet.spritesheetPath);
  const spec = EXTERNAL_SHEET[version];
  if (header.width !== spec.width || header.height !== spec.height) {
    throw new PackSpecError([
      issue(
        'spritesheet.webp',
        'E_EXTERNAL_SIZE',
        `v${version} 图集必须是 ${spec.width}×${spec.height}，实际 ${header.width}×${header.height}`,
      ),
    ]);
  }
  if (pet.spritesheetPath !== 'spritesheet.webp') {
    // 素材允许放在子路径，但写进小羯包时统一改名为 atlas.webp；这里只记录来源即可。
  }

  let submission: Record<string, unknown> | undefined;
  if (existsSync(join(sourceDir, 'submission.json'))) {
    try {
      const raw = JSON.parse(readFileSync(join(sourceDir, 'submission.json'), 'utf8')) as unknown;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) submission = raw as Record<string, unknown>;
    } catch { /* 投稿元数据可选，损坏时不阻断宠物本体 */ }
  }
  const submissionSha = submission && typeof submission.spritesheet_sha256 === 'string'
    ? submission.spritesheet_sha256
    : undefined;
  if (submissionSha && SHA256.test(submissionSha) && submissionSha !== sheetSha) {
    throw new PackSpecError([
      issue('submission.json.spritesheet_sha256', 'E_EXTERNAL_HASH', '与 spritesheet.webp 实际 sha256 不一致'),
    ]);
  }

  const reserved = new Set(opts.reservedIds ?? RESERVED_PACK_IDS);
  const id = chooseId(pet.id, opts.destRoot, reserved);
  const name = typeof pet.displayName === 'string' && pet.displayName.trim()
    ? pet.displayName.trim()
    : pet.id;
  const recipes = stateRecipes(version);
  const roles = { idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' } as const;
  const states: Record<string, SingleAtlasManifest['states'][string]> = {};
  const animations: Record<string, Record<string, unknown>> = {};
  const frames: SingleAtlasManifest['frames'] = [];
  let frameStart = 0;
  for (const recipe of recipes) {
    const cells = Array.from(
      { length: recipe.repeat ?? 1 },
      () => recipe.columns.map((col) => ({ row: recipe.row, col })),
    ).flat();
    // 逐帧时长只写给能对上整行时长的状态；walk/dash（位移锁相）与 sleep（2fps）
    // 以及没有对应行的 look_left/look_right 都保持平均 fps。
    const rowDurations = recipe.durationRow ? ROW_DURATIONS[recipe.durationRow] : undefined;
    const durations = rowDurations && rowDurations.length === cells.length
      ? [...rowDurations]
      : undefined;
    const meta: SpriteStateMetaV2 = {
      fps: recipe.fps,
      loop: recipe.loop,
      priority: recipe.priority,
      facing: recipe.facing,
      frames: cells.length,
      ...(recipe.role ? { role: recipe.role } : {}),
      ...(recipe.mirrorOnMove ? { mirrorOnMove: true } : {}),
      ...(recipe.moveSpeed !== undefined ? { moveSpeed: recipe.moveSpeed } : {}),
      ...(durations ? { frameDurationsMs: durations } : {}),
    };
    states[recipe.state] = { ...meta, frameStart };
    animations[recipe.state] = {
      fps: recipe.fps,
      loop: recipe.loop,
      priority: recipe.priority,
      facing: recipe.facing,
      ...(recipe.role ? { role: recipe.role } : {}),
      ...(recipe.next ? { next: recipe.next } : {}),
      ...(recipe.moveSpeed !== undefined ? { moveSpeed: recipe.moveSpeed } : {}),
      ...(durations ? { frameDurationsMs: [...durations] } : {}),
    };
    cells.forEach((cell, i) => {
      frames.push({
        index: frameStart + i,
        state: recipe.state,
        stateIndex: i,
        x: cell.col * EXTERNAL_CELL.w,
        y: cell.row * EXTERNAL_CELL.h,
        w: EXTERNAL_CELL.w,
        h: EXTERNAL_CELL.h,
      });
    });
    frameStart += cells.length;
  }
  const lossless = isWebpLossless(sheetBytes);
  const description = typeof pet.description === 'string' ? pet.description : undefined;
  const atlas: SingleAtlasManifest = {
    format: 'xpet-single-atlas',
    formatVersion: 1,
    generatedBy: 'packages/pet-core/src/external-pet.ts',
    packId: id,
    skinId: null,
    atlas: {
      file: 'atlas.webp',
      format: 'webp',
      lossless,
      sha256: sheetSha,
      width: spec.width,
      height: spec.height,
      columns: 8,
      rows: spec.rows,
      layout: 'state-rows',
      frameSize: { w: EXTERNAL_CELL.w, h: EXTERNAL_CELL.h },
      padding: 0,
    },
    frameCount: frames.length,
    states,
    roles,
    frames,
    ...(version === 2 ? { looks: externalLooks() } : {}),
    walkLeft: rowCols('running-left').map((col) => ({
      x: col * EXTERNAL_CELL.w,
      y: ROW_INDEX['running-left'] * EXTERNAL_CELL.h,
      w: EXTERNAL_CELL.w,
      h: EXTERNAL_CELL.h,
    })),
    source: {
      type: 'external-pet',
      sourceId: pet.id,
      sourceVersion: version,
      ...(submission ? {
        author: submission.author,
        license: submission.license,
        sourceUrl: submission.source_url,
      } : {}),
    },
  };
  const pack = {
    kind: 'pack',
    specVersion: 1,
    id,
    name,
    version: '0.1.0',
    runtimeConfigVersion: 1,
    canvas: { width: 256, height: 256, scale: 0.5 },
    anchor: 'feet-center',
    animations,
    persona: { name, language: 'zh', dir: 'persona' },
    ...(description ? { description } : {}),
    bubble: { enabled: false },
    viewSets: { enabled: false },
    // 外部宠物只有 8 帧跑步循环，官方没有约定地面速度；运行时按实际帧的
    // 脚/腿跨度校准步幅（autoStride），并允许低帧素材按速度降步频。
    behaviors: { swim: { autoStride: true, minFps: 4 } },
  };
  const temp = mkdtempSync(join(tmpdir(), 'xpet-external-'));
  try {
    mkdirSync(join(temp, 'sprites'), { recursive: true });
    mkdirSync(join(temp, 'persona'), { recursive: true });
    writeFileSync(join(temp, 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
    writeFileSync(join(temp, 'sprites', 'atlas.json'), `${JSON.stringify(atlas, null, 2)}\n`, 'utf8');
    copyFileSync(sheetAbs, join(temp, 'sprites', 'atlas.webp'));
    for (const recipe of recipes) {
      writeFileSync(join(temp, 'persona', `${recipe.state}.txt`), '', 'utf8');
    }
    writeFileSync(
      join(temp, 'external-source.json'),
      `${JSON.stringify({ kind: 'external-pet', pet, submission: submission ?? null }, null, 2)}\n`,
      'utf8',
    );
    const loaded = importPack({ sourceDir: temp, destRoot: opts.destRoot, reservedIds: opts.reservedIds });
    return {
      loaded,
      id,
      name,
      states: recipes.map((r) => r.state),
      source: {
        sourceId: pet.id,
        version,
        ...(submission && typeof submission.author === 'string' ? { author: submission.author } : {}),
        ...(submission && typeof submission.license === 'string' ? { license: submission.license } : {}),
        ...(submission && typeof submission.source_url === 'string' ? { sourceUrl: submission.source_url } : {}),
      },
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
