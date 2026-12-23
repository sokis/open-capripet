import { createHash } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import {
  PackSpecError,
  issue,
  validatePack,
  validatePersonaFiles,
  validateSingleAtlas,
  singleAtlasToSpriteManifest,
  validateSpriteManifestV2,
  type ActionSpec,
  type ActionsFile,
  type InteractionsFile,
  type PackManifest,
  type SpriteManifestV2,
} from '@xpet/pet-spec';
import { resolveInside } from './paths.ts';
import { loadInteractions } from './interactions.ts';
import { loadActions } from './actions.ts';

export const LIMITS = {
  maxFileBytes: 8 * 1024 * 1024,
  maxAtlasBytes: 32 * 1024 * 1024,
  maxPackBytes: 200 * 1024 * 1024,
  maxFiles: 5000,
  allowedExt: new Set(['.json', '.png', '.webp', '.txt', '.md']),
} as const;

export interface PackFile {
  rel: string;
  sha256: string;
  size: number;
}

// 没有 actions.json 的包（典型是外部导入宠物）过去在星环里没有任何表情/动作，
// 只剩聊天/待办/更多/休息。这里按「包实际具备的标准状态」生成一组默认动作。
// 这 5 条与 capricorn 的 ring 动作完全同构（id/文案/states/标签/反馈/意图/天气自主），
// 这样不同宠物包的星环、单击轮播和动作反馈才不会各走一套；缺失的状态自动跳过。
const DEFAULT_RING_ACTIONS: ReadonlyArray<ActionSpec> = [
  {
    id: 'cheer', label: '欢呼', states: ['cheer'], tags: ['click', 'ring'],
    intents: ['celebrate', 'play', 'react_weather'], weight: 0.8,
    feedback: { effect: 'novelty', strength: 0.6 }, maxPerHour: 3,
    autonomous: true, when: { weather: ['snow'] },
  },
  {
    id: 'look-away', label: '东张西望', states: ['look_left', 'look_right'], tags: ['click', 'ring'],
    intents: ['seek', 'avoid', 'react_weather'], weight: 0.5,
    feedback: { effect: 'novelty', strength: 0.4 }, maxPerHour: 4,
    autonomous: true, when: { weather: ['wind'] },
  },
  {
    id: 'nod', label: '应答', states: ['interact'], tags: ['click', 'ring'],
    intents: ['comfort', 'seek'], weight: 0.4,
    feedback: { effect: 'comfort', strength: 0.5 }, maxPerHour: 3,
  },
  {
    id: 'crouch', label: '蹲一下', states: ['crouch'], tags: ['click', 'ring'],
    intents: ['react_weather', 'avoid', 'rest'], weight: 0.3,
    feedback: { effect: 'relief', strength: 0.4 }, maxPerHour: 2,
    autonomous: true, when: { weather: ['storm'] },
  },
  {
    id: 'greet', label: '打招呼', states: ['greet'], tags: ['click', 'notice', 'ring'],
    intents: ['seek'], weight: 0.5,
    feedback: { effect: 'comfort', strength: 0.5 }, maxPerHour: 2,
  },
];

/** 无 actions.json 的包按现有动画状态合成默认表情动作（只取真实存在的状态）。 */
export function defaultActionsFor(animations: Record<string, unknown>): ActionsFile {
  const present = new Set(Object.keys(animations || {}));
  const actions: ActionSpec[] = [];
  for (const spec of DEFAULT_RING_ACTIONS) {
    const states = spec.states.filter((state) => present.has(state));
    if (!states.length) continue;
    actions.push({
      ...spec,
      states: [...states],
      tags: [...(spec.tags || [])],
      ...(spec.intents ? { intents: [...spec.intents] } : {}),
      ...(spec.feedback ? { feedback: { ...spec.feedback } } : {}),
      ...(spec.when ? { when: { ...spec.when, ...(spec.when.weather ? { weather: [...spec.when.weather] } : {}) } } : {}),
    });
  }
  return { specVersion: 1, actions };
}

export interface LoadedPack {
  root: string;
  manifest: PackManifest;
  files: PackFile[];
  digest: string;
  sprites?: SpriteManifestV2;
  interactions: InteractionsFile;
  actions: ActionsFile;
}

const sha256 = (buf: Buffer | string): string =>
  createHash('sha256').update(buf).digest('hex');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP_SIGNATURE = Buffer.from('RIFF', 'ascii');

interface SheetHeader {
  width: number;
  height: number;
}

/** 读 sheet 文件头校验签名并返回尺寸，按扩展名分派 PNG / WebP。 */
export function readPngHeader(abs: string, rel: string): SheetHeader {
  const ext = rel.slice(rel.lastIndexOf('.')).toLowerCase();
  return ext === '.webp' ? readWebpHeader(abs, rel) : readPngOnlyHeader(abs, rel);
}

/** 只读前 24 字节，校验 PNG 签名与 IHDR 后返回尺寸。 */
function readPngOnlyHeader(abs: string, rel: string): SheetHeader {
  let fd: number | undefined;
  try {
    fd = openSync(abs, 'r');
    const buf = Buffer.alloc(24);
    const n = readSync(fd, buf, 0, 24, 0);
    if (
      n < 24 ||
      !buf.subarray(0, 8).equals(PNG_SIGNATURE) ||
      buf.toString('ascii', 12, 16) !== 'IHDR'
    ) {
      throw new PackSpecError([issue(rel, 'E_PNG', '不是合法的 PNG 文件')]);
    }
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } catch (error) {
    if (error instanceof PackSpecError) throw error;
    throw new PackSpecError([issue(rel, 'E_PNG', `无法读取 PNG 头：${(error as Error).message}`)]);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** WebP 尺寸：支持 VP8L（无损）/VP8X/VP8（有损），只读前 30 字节。 */
function readWebpHeader(abs: string, rel: string): SheetHeader {
  let fd: number | undefined;
  try {
    fd = openSync(abs, 'r');
    const buf = Buffer.alloc(30);
    const n = readSync(fd, buf, 0, 30, 0);
    if (n < 20 || !buf.subarray(0, 4).equals(WEBP_SIGNATURE) || buf.toString('ascii', 8, 12) !== 'WEBP') {
      throw new PackSpecError([issue(rel, 'E_WEBP', '不是合法的 WebP 文件')]);
    }
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8L') {
      // VP8L: 0x2f + 14bit(w-1) + 14bit(h-1)，小端位序
      const b0 = buf[21] ?? 0, b1 = buf[22] ?? 0, b2 = buf[23] ?? 0, b3 = buf[24] ?? 0;
      const width = ((b0 | ((b1 & 0x3f) << 8)) & 0x3fff) + 1;
      const height = (((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)) & 0x3fff) + 1;
      if (width <= 0 || height <= 0) throw new Error('VP8L 尺寸非法');
      return { width, height };
    }
    if (chunk === 'VP8 ') {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      if (!width || !height) throw new Error('VP8 尺寸非法');
      return { width, height };
    }
    if (chunk === 'VP8X') {
      const width = buf.readUIntLE(24, 3) + 1;
      const height = buf.readUIntLE(27, 3) + 1;
      if (width <= 0 || height <= 0) throw new Error('VP8X 尺寸非法');
      return { width, height };
    }
    throw new PackSpecError([issue(rel, 'E_WEBP', `未知 WebP chunk ${chunk}`)]);
  } catch (error) {
    if (error instanceof PackSpecError) throw error;
    throw new PackSpecError([issue(rel, 'E_WEBP', `无法读取 WebP 头：${(error as Error).message}`)]);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const relOf = (root: string, abs: string): string =>
  relative(root, abs).split(sep).join('/');

// macOS Finder / Spotlight / Windows 资源管理器会在目录里留下系统元数据文件；
// 它们不属于宠物包内容，但过去会让整包校验报「不允许的文件类型 .DS_Store」。
// 只跳过这些已知 OS 文件/目录；其它未知扩展名仍严格拒绝。
const OS_METADATA_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
const OS_METADATA_DIRS = new Set([
  '.Spotlight-V100', '.Trashes', '.fseventsd', '.TemporaryItems', '.DocumentRevisions-V100',
]);
function isOsMetadata(name: string): boolean {
  return OS_METADATA_FILES.has(name) || name.startsWith('._') || OS_METADATA_DIRS.has(name);
}

function walk(root: string, dir = root, out: string[] = []): string[] {
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch (error) {
    throw new PackSpecError([
      issue(relOf(root, dir), 'E_IO', `无法读取目录：${(error as Error).message}`),
    ]);
  }
  for (const name of names) {
    if (isOsMetadata(name)) continue;
    const abs = join(dir, name);
    const rel = relOf(root, abs);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(abs);
    } catch (error) {
      throw new PackSpecError([issue(rel, 'E_IO', `无法读取文件：${(error as Error).message}`)]);
    }
    if (st.isSymbolicLink()) {
      throw new PackSpecError([issue(rel, 'E_SYMLINK', '包内不允许符号链接')]);
    }
    if (st.isDirectory()) {
      walk(root, abs, out);
    } else if (st.isFile()) {
      out.push(abs);
      if (out.length > LIMITS.maxFiles) {
        throw new PackSpecError([issue(rel, 'E_FILE_COUNT', '文件数超过 5000')]);
      }
    }
  }
  return out;
}

export function loadPack(
  root: string,
  opts: { requireSprites?: boolean } = {},
): LoadedPack {
  let rootAbs: string;
  try {
    rootAbs = realpathSync(root);
  } catch {
    throw new PackSpecError([issue('', 'E_ROOT', `包目录不存在或不可读：${root}`)]);
  }

  const packPath = resolveInside(rootAbs, 'pack.json');
  let raw: unknown;
  try {
    const st = statSync(packPath);
    if (st.size > LIMITS.maxFileBytes) {
      throw new PackSpecError([issue('pack.json', 'E_FILE_SIZE', 'pack.json 超过 8MB')]);
    }
    raw = JSON.parse(readFileSync(packPath, 'utf8'));
  } catch (error) {
    if (error instanceof PackSpecError) throw error;
    throw new PackSpecError([
      issue('pack.json', 'E_JSON', `pack.json 无法读取或解析：${(error as Error).message}`),
    ]);
  }

  const result = validatePack(raw, { path: packPath });
  if (!result.ok) throw new PackSpecError(result.issues);
  // interactions.json / actions.json 都是可选的包级数据；存在就必须通过校验。
  const interactions = loadInteractions(rootAbs);
  const loadedActions = loadActions(rootAbs);
  // 包没有动作目录时，用标准状态补一组星环表情动作；有 actions.json 的包保持原样。
  const actions = loadedActions.actions.length
    ? loadedActions
    : defaultActionsFor(result.value.animations);

  const files: PackFile[] = [];
  let total = 0;
  for (const abs of walk(rootAbs)) {
    const rel = relOf(rootAbs, abs);
    const ext = extname(abs).toLowerCase();
    if (!LIMITS.allowedExt.has(ext)) {
      throw new PackSpecError([issue(rel, 'E_EXT', `不允许的文件类型 ${ext}`)]);
    }
    const st = statSync(abs);
    const maxBytes = rel === 'sprites/atlas.webp' ? LIMITS.maxAtlasBytes : LIMITS.maxFileBytes;
    if (st.size > maxBytes) {
      throw new PackSpecError([issue(rel, 'E_FILE_SIZE', rel === 'sprites/atlas.webp' ? '单图集超过 32MB' : '单文件超过 8MB')]);
    }
    total += st.size;
    if (total > LIMITS.maxPackBytes) {
      throw new PackSpecError([issue(rel, 'E_PACK_SIZE', '整包超过 200MB')]);
    }
    files.push({ rel, sha256: sha256(readFileSync(abs)), size: st.size });
  }

  const personaIssues = validatePersonaFiles(
    result.value.persona,
    Object.keys(result.value.animations),
    files.map((f) => f.rel),
  );
  if (personaIssues.length) throw new PackSpecError(personaIssues);

  let sprites: SpriteManifestV2 | undefined;
  if (opts.requireSprites) {
    const atlasRel = 'sprites/atlas.json';
    if (files.some((f) => f.rel === atlasRel)) {
      let atlasRaw: unknown;
      try {
        atlasRaw = JSON.parse(readFileSync(join(rootAbs, atlasRel), 'utf8'));
      } catch (error) {
        throw new PackSpecError([
          issue(atlasRel, 'E_JSON', `atlas.json 无法解析：${(error as Error).message}`),
        ]);
      }
      const atlasResult = validateSingleAtlas(atlasRaw, {
        packId: result.value.id,
        states: Object.keys(result.value.animations),
      });
      if (!atlasResult.ok) {
        throw new PackSpecError(atlasResult.issues.map((i) => ({
          ...i,
          path: `${atlasRel}:${i.path}`,
        })));
      }
      const atlas = atlasResult.value;
      const atlasFileRel = `sprites/${atlas.atlas.file}`;
      const rels = new Set(files.map((f) => f.rel));
      if (!rels.has(atlasFileRel)) {
        throw new PackSpecError([issue(atlasFileRel, 'E_SHEET', `缺少单图集文件 ${atlas.atlas.file}`)]);
      }
      const header = readPngHeader(resolveInside(rootAbs, atlasFileRel), atlasFileRel);
      if (header.width !== atlas.atlas.width || header.height !== atlas.atlas.height) {
        throw new PackSpecError([
          issue(
            atlasFileRel,
            'E_WEBP',
            `单图集实际尺寸 ${header.width}×${header.height} 与 atlas.json ${atlas.atlas.width}×${atlas.atlas.height} 不符`,
          ),
        ]);
      }
      sprites = singleAtlasToSpriteManifest(atlas);
    } else {
    const manifestRel = 'sprites/manifest.json';
    if (!files.some((f) => f.rel === manifestRel)) {
      throw new PackSpecError([
        issue(manifestRel, 'E_SPRITES', '缺少 sprites/manifest.json 或单图集 sprites/atlas.json'),
      ]);
    }

    let spriteRaw: unknown;
    try {
      spriteRaw = JSON.parse(readFileSync(join(rootAbs, manifestRel), 'utf8'));
    } catch (error) {
      throw new PackSpecError([
        issue(manifestRel, 'E_JSON', `sprites/manifest.json 无法解析：${(error as Error).message}`),
      ]);
    }

    const spriteResult = validateSpriteManifestV2(spriteRaw, {
      states: Object.keys(result.value.animations),
    });
    if (!spriteResult.ok) throw new PackSpecError(spriteResult.issues);
    sprites = spriteResult.value;

    const rels = new Set(files.map((f) => f.rel));
    for (const [state, sheet] of Object.entries(sprites.sheets)) {
      const sheetRel = `sprites/${sheet.file}`;
      if (!rels.has(sheetRel)) {
        throw new PackSpecError([
          issue(sheetRel, 'E_SHEET', `状态 ${state} 缺少 sheet 文件 ${sheet.file}`),
        ]);
      }
      const header = readPngHeader(resolveInside(rootAbs, sheetRel), sheetRel);
      if (header.width !== sheet.width || header.height !== sheet.height) {
        throw new PackSpecError([
          issue(
            sheetRel,
            'E_PNG',
            `sheet 实际尺寸 ${header.width}×${header.height} 与 manifest ${sheet.width}×${sheet.height} 不符`,
          ),
        ]);
      }
    }

    // source.digest 可复现性：按 manifest 自身重算，防止手改帧元数据后 digest 仍“看起来合法”。
    const chunks: string[] = [];
    for (const [state, sheet] of Object.entries(sprites.sheets)) {
      for (const frame of sheet.frames) {
        chunks.push(`${state}/${frame.index}:${frame.source ?? ''}:${frame.sha256}`);
      }
    }
    const expectedDigest = sha256(chunks.map((c) => `${c}\n`).join(''));
    if (sprites.source && sprites.source.digest !== expectedDigest) {
      throw new PackSpecError([
        issue('source.digest', 'E_DIGEST', '与 manifest 帧摘要不一致，可能被手工修改'),
      ]);
    }
    }
  }

  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const digest = sha256(JSON.stringify(files.map((f) => [f.rel, f.sha256])));
  return { root: rootAbs, manifest: result.value, files, digest, sprites, interactions, actions };
}
