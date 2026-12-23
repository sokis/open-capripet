import type { PetState } from '@xpet/contracts';
import {
  PACK_ID_PATTERN,
  mergeSkinManifest,
  singleAtlasToSpriteManifest,
  validatePack,
  validateSkin,
  validateSkinAgainstPack,
  validateSingleAtlas,
  validateSpriteManifestV2,
  type PackManifest,
  type SkinManifest,
  type SpriteManifestV2,
} from '@xpet/pet-spec';

export interface LoadedSprites {
  pack: PackManifest;
  manifest: SpriteManifestV2;
  skinId: string | null;
  atlasMode: boolean;
  images: Map<PetState, HTMLImageElement>;
}

const params = new URLSearchParams(window.location.search);
const PACK_ID = params.get('pack') || 'capricorn';
const SKIN_ID = params.get('skin') || null;

// publicDir 是仓库 packs/，Vite 把它的内容挂到站点根，因此这里是 /capricorn/...，不是 /packs/capricorn/...
const asset = (rel: string) => `${import.meta.env.BASE_URL}${PACK_ID}/${rel}`;

async function readJson(url: string, hint: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} 读取失败（${res.status}）；${hint}`);
  try {
    return await res.json();
  } catch {
    // dev server 的 SPA fallback 会把不存在的资源回成 index.html（200 但不是 JSON）。
    throw new Error(`${url} 返回的不是 JSON（${res.status}）；${hint}`);
  }
}

/** 返回 null 表示文件不存在（SPA fallback 会回 200 的 index.html，所以也看 Content-Type）。 */
async function readJsonIfPresent(url: string, hint: string): Promise<unknown | null> {
  const res = await fetch(url);
  if (!res.ok) return null;
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (!type.includes('json')) return null;
  try {
    return await res.json();
  } catch {
    throw new Error(`${url} 返回的不是 JSON（${res.status}）；${hint}`);
  }
}

const ID_RULE = `须匹配 ${PACK_ID_PATTERN.source}`;

/** 加载 pack + 可选皮肤，先校验再画；不合法直接抛错。 */
export async function loadSprites(): Promise<LoadedSprites> {
  if (!PACK_ID_PATTERN.test(PACK_ID)) {
    throw new Error(`?pack= 非法（${PACK_ID || '空'}）：${ID_RULE}，例如 ?pack=capricorn`);
  }
  if (SKIN_ID !== null && !PACK_ID_PATTERN.test(SKIN_ID)) {
    throw new Error(`?skin= 非法（${SKIN_ID || '空'}）：${ID_RULE}，例如 ?skin=alt`);
  }

  const rawPack = await readJson(
    asset('pack.json'),
    `请检查 ?pack= 是否指向存在的包（当前 ${PACK_ID}）`,
  );
  const packResult = validatePack(rawPack);
  if (!packResult.ok) {
    throw new Error(`pack.json 非法：${packResult.issues.slice(0, 3).map((i) => `${i.path} ${i.message}`).join('；')}`);
  }
  const pack = packResult.value;
  if (pack.id !== PACK_ID) {
    throw new Error(`pack.json 的 id（${pack.id}）与 ?pack=（${PACK_ID}）不一致`);
  }

  const states = Object.keys(pack.animations) as PetState[];
  const rawAtlas = await readJsonIfPresent(
    asset('sprites/atlas.json'),
    '单图集的 sprites/atlas.json 无法解析',
  );
  const atlasMode = rawAtlas !== null;
  let manifest: SpriteManifestV2;
  if (rawAtlas !== null) {
    const atlasResult = validateSingleAtlas(rawAtlas, {
      packId: PACK_ID,
      states,
    });
    if (!atlasResult.ok) {
      throw new Error(`单图集契约非法：${atlasResult.issues.slice(0, 3).map((i) => `${i.path} ${i.message}`).join('；')}`);
    }
    manifest = singleAtlasToSpriteManifest(atlasResult.value);
  } else {
    const rawManifest = await readJson(
      asset('sprites/manifest.json'),
      '先跑 pnpm sprites:build 生成雪碧图，或生成 sprites/atlas.json',
    );
    const manifestResult = validateSpriteManifestV2(rawManifest, { states });
    if (!manifestResult.ok) {
      throw new Error(`雪碧图契约非法：${manifestResult.issues.slice(0, 3).map((i) => `${i.path} ${i.message}`).join('；')}`);
    }
    manifest = manifestResult.value;
  }
  let skin: SpriteManifestV2 | null = null;
  let skinId: string | null = null;

  if (SKIN_ID) {
    const rawSkin = await readJson(
      asset(`skins/${SKIN_ID}/skin.json`),
      `请检查 ?skin= 是否指向存在的皮肤（当前 ${SKIN_ID}）`,
    );
    const skinResult = validateSkin(rawSkin);
    if (!skinResult.ok) {
      throw new Error(`skin.json 非法：${skinResult.issues.slice(0, 3).map((i) => i.message).join('；')}`);
    }
    const skinMeta: SkinManifest = skinResult.value;
    if (skinMeta.id !== SKIN_ID) {
      throw new Error(`skin.json 的 id（${skinMeta.id}）与 ?skin=（${SKIN_ID}）不一致`);
    }
    const rawSkinManifest = await readJson(
      asset(`skins/${SKIN_ID}/${skinMeta.sprites}`),
      `检查皮肤 ${SKIN_ID} 的 sprites/manifest.json 是否完整，或先跑 pnpm sprites:build`,
    );
    const skinManifestResult = validateSpriteManifestV2(rawSkinManifest, {
      states: Object.keys(pack.animations),
      allowSubset: true,
    });
    if (!skinManifestResult.ok) {
      throw new Error(`皮肤 manifest 非法：${skinManifestResult.issues.slice(0, 3).map((i) => i.message).join('；')}`);
    }
    const cross = validateSkinAgainstPack(skinManifestResult.value, manifest, pack);
    if (cross.length) throw new Error(`皮肤与基础包不一致：${cross.slice(0, 3).map((i) => i.message).join('；')}`);
    skin = skinManifestResult.value;
    skinId = skinMeta.id;
    manifest = mergeSkinManifest(manifest, skinManifestResult.value);
  }

  const images = new Map<PetState, HTMLImageElement>();
  const sharedImages = new Map<string, Promise<HTMLImageElement>>();
  await Promise.all(states.map(async (state) => {
    const sheet = manifest.sheets[state];
    if (!sheet) throw new Error(`${state}: 有效 manifest 缺少 sheet`);
    const rel = skin && Object.hasOwn(skin.sheets, state)
      ? `skins/${SKIN_ID}/sprites/${sheet.file}`
      : `sprites/${sheet.file}`;
    const load = () => new Promise<HTMLImageElement>((resolve, reject) => {
      const next = new Image();
      next.onload = () => resolve(next);
      next.onerror = () => reject(new Error(`${state}: ${rel} 加载失败`));
      next.src = asset(rel);
    });
    const pending = sheet.asset
      ? sharedImages.get(sheet.asset) ?? load()
      : load();
    if (sheet.asset && !sharedImages.has(sheet.asset)) sharedImages.set(sheet.asset, pending);
    const img = await pending;
    if (img.naturalWidth !== sheet.width || img.naturalHeight !== sheet.height) {
      throw new Error(`${state}: sheet 实际尺寸 ${img.naturalWidth}×${img.naturalHeight} 与 manifest 不符`);
    }
    images.set(state, img);
  }));

  return { pack, manifest, skinId, images, atlasMode };
}

/** 与 renderer.js 的 isFlipped() 同一套规则。 */
export function shouldFlip(facing: string, mirrorOnMove: boolean, dir: 1 | -1): boolean {
  if (!mirrorOnMove || facing === 'front') return false;
  return facing === 'left' ? dir > 0 : dir < 0;
}

/** 与运行时 framesFromAtlas 相同的 fit：原生 256 帧不变，异形帧等比居中，不拉伸。 */
export function drawSpriteFrame(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  frame: { x: number; y: number; w: number; h: number },
  width: number,
  height: number,
): void {
  const scale = Math.min(width / frame.w, height / frame.h);
  const dw = frame.w * scale;
  const dh = frame.h * scale;
  ctx.drawImage(
    img, frame.x, frame.y, frame.w, frame.h,
    (width - dw) / 2, (height - dh) / 2, dw, dh,
  );
}
