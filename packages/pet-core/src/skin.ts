import { existsSync, readFileSync, statSync, type Stats } from 'node:fs';
import {
  PACK_ID_PATTERN,
  PackSpecError,
  issue,
  mergeSkinManifest,
  validateSkin,
  validateSkinAgainstPack,
  validateSpriteManifestV2,
  type SkinManifest,
  type SpriteManifestV2,
} from '@xpet/pet-spec';
import { LIMITS, readPngHeader, type LoadedPack } from './loader.ts';
import { resolveInside } from './paths.ts';

export interface LoadedSkin {
  id: string;
  dir: string;
  manifest: SkinManifest;
  sprites: SpriteManifestV2;
  merged: SpriteManifestV2;
}

export function loadSkin(pack: LoadedPack, skinId: string): LoadedSkin {
  if (typeof skinId !== 'string' || !PACK_ID_PATTERN.test(skinId)) {
    throw new PackSpecError([issue('skin', 'E_ID', '皮肤 id 非法')]);
  }
  if (!pack.sprites) {
    throw new PackSpecError([issue('sprites', 'E_SPRITES', '加载皮肤前必须先加载基础 manifest')]);
  }

  const skinLabel = `skins/${skinId}`;
  let dir: string;
  let skinPath: string;
  let skinStat: Stats;
  try {
    dir = resolveInside(pack.root, skinLabel);
    skinPath = resolveInside(dir, 'skin.json');
    skinStat = statSync(skinPath);
    if (!skinStat.isFile()) throw new Error('skin.json 不是普通文件');
  } catch (error) {
    throw new PackSpecError([
      issue('skin', 'E_SKIN_NOT_FOUND', `皮肤 ${skinId} 不存在或不可读：${(error as Error).message}`),
    ]);
  }
  if (skinStat.size > LIMITS.maxFileBytes) {
    throw new PackSpecError([issue('skin.json', 'E_FILE_SIZE', 'skin.json 超过 8MB')]);
  }

  let rawSkin: unknown;
  try {
    rawSkin = JSON.parse(readFileSync(skinPath, 'utf8'));
  } catch (error) {
    throw new PackSpecError([
      issue('skin.json', 'E_JSON', `skin.json 无法读取或解析：${(error as Error).message}`),
    ]);
  }
  const skinResult = validateSkin(rawSkin, { path: skinPath });
  if (!skinResult.ok) throw new PackSpecError(skinResult.issues);
  if (skinResult.value.id !== skinId) {
    throw new PackSpecError([issue('skin.id', 'E_SKIN_ID', `必须等于目录名 ${skinId}`)]);
  }

  const manifestRel = skinResult.value.sprites;
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(readFileSync(resolveInside(dir, manifestRel), 'utf8'));
  } catch (error) {
    throw new PackSpecError([
      issue(manifestRel, 'E_JSON', `皮肤 manifest 无法解析：${(error as Error).message}`),
    ]);
  }
  const spriteResult = validateSpriteManifestV2(rawManifest, {
    states: Object.keys(pack.manifest.animations),
    allowSubset: true,
  });
  if (!spriteResult.ok) throw new PackSpecError(spriteResult.issues);

  const crossIssues = validateSkinAgainstPack(spriteResult.value, pack.sprites, pack.manifest);
  if (crossIssues.length) throw new PackSpecError(crossIssues);

  for (const [state, sheet] of Object.entries(spriteResult.value.sheets)) {
    const rel = `sprites/${sheet.file}`;
    const abs = resolveInside(dir, rel);
    if (!existsSync(abs)) {
      throw new PackSpecError([issue(rel, 'E_SHEET', `皮肤状态 ${state} 缺少 sheet`)]);
    }
    const header = readPngHeader(abs, rel);
    if (header.width !== sheet.width || header.height !== sheet.height) {
      throw new PackSpecError([
        issue(rel, 'E_PNG', `sheet 实际尺寸 ${header.width}×${header.height} 与 manifest 不符`),
      ]);
    }
  }

  return {
    id: skinId,
    dir,
    manifest: skinResult.value,
    sprites: spriteResult.value,
    merged: mergeSkinManifest(pack.sprites, spriteResult.value),
  };
}

export interface SheetLocation {
  root: string;
  rel: string;
}

/** 有效 sheet 的位置：皮肤覆盖了该状态就用皮肤根，否则用基础包根。 */
export function sheetSource(
  pack: LoadedPack,
  skin: LoadedSkin | null,
  state: string,
): SheetLocation {
  const manifest = skin ? skin.merged : pack.sprites;
  if (!manifest) throw new PackSpecError([issue('sprites', 'E_SPRITES', '包没有有效 manifest')]);
  const sheet = Object.hasOwn(manifest.sheets, state) ? manifest.sheets[state] : undefined;
  if (!sheet) throw new PackSpecError([issue(`sprites.${state}`, 'E_MISSING', '状态没有 sheet')]);
  if (skin && Object.hasOwn(skin.sprites.sheets, state)) {
    return { root: skin.dir, rel: `sprites/${sheet.file}` };
  }
  return { root: pack.root, rel: `sprites/${sheet.file}` };
}
