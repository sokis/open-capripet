import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  ENV_BEHAVIOR_KEYS,
  EXT_ATLAS_PATH,
  PackSpecError,
  issue,
  isObject,
  mergeExtensionManifest,
  validateActions,
  validateExtension,
  validateExtensionAgainstPack,
  validateSingleAtlas,
  singleAtlasToSpriteManifest,
  validateSpriteManifestV2,
  validateStory,
  type ActionSpec,
  type ActionsFile,
  type ExtensionManifest,
  type SpriteManifestV2,
  type StoryFile,
  type StoryStep,
} from '@xpet/pet-spec';
import { findAction } from './actions.ts';
import { LIMITS, readPngHeader, type LoadedPack } from './loader.ts';
import { resolveInside } from './paths.ts';

const EMPTY_ACTIONS: ActionsFile = { specVersion: 1, actions: [] };
/** 剧情文件上限：比通用包文件小，剧情只是短文本清单。 */
const MAX_STORY_BYTES = 64 * 1024;

export interface LoadedExtension {
  id: string;
  dir: string;
  manifest: ExtensionManifest;
  /** 扩展自己的精灵清单（只含新增状态，roles 已用基础包补全）。 */
  sprites: SpriteManifestV2;
  /** 基础包 + 该扩展合并后的有效 manifest。 */
  merged: SpriteManifestV2;
  actions: ActionsFile;
  personaDir: string | null;
  /** 资料片剧情；校验失败或未声明时为 null。 */
  story: StoryFile | null;
  /** 剧情校验失败原因（非致命，详情页展示并回退）。 */
  storyError: string | null;
}

function readJson(root: string, rel: string, code: string, maxBytes = LIMITS.maxFileBytes): unknown {
  let abs: string;
  try {
    abs = resolveInside(root, rel);
  } catch (error) {
    if (error instanceof PackSpecError) throw error;
    throw new PackSpecError([issue(rel, code, `无法读取：${(error as Error).message}`)]);
  }
  let size: number;
  try {
    const st = statSync(abs);
    if (!st.isFile()) throw new Error('不是普通文件');
    size = st.size;
  } catch (error) {
    throw new PackSpecError([issue(rel, code, `无法读取：${(error as Error).message}`)]);
  }
  if (size > maxBytes) {
    throw new PackSpecError([issue(rel, 'E_FILE_SIZE', `${rel} 超过 ${maxBytes} 字节`)]);
  }
  try {
    return JSON.parse(readFileSync(abs, 'utf8'));
  } catch (error) {
    throw new PackSpecError([issue(rel, 'E_JSON', `无法解析：${(error as Error).message}`)]);
  }
}

/**
 * 加载并校验一个内容扩展包。纯数据：只读文件，不执行任何代码。
 * 扩展只能新增状态；records/sheet/PNG/actions/behaviors 全部静态校验。
 */
export function loadExtension(base: LoadedPack, extId: string, extDir: string): LoadedExtension {
  if (!base.sprites) {
    throw new PackSpecError([issue('sprites', 'E_EXT_REQUIRES', '加载扩展前必须先加载基础 manifest')]);
  }
  try {
    if (!statSync(extDir).isDirectory()) throw new Error('不是目录');
  } catch {
    throw new PackSpecError([issue('extension', 'E_EXT_NOT_FOUND', `扩展 ${extId} 不存在`)]);
  }

  const extManifestPath = resolveInside(extDir, 'extension.json');
  const parsed = validateExtension(readJson(extDir, 'extension.json', 'E_EXT_NOT_FOUND'), { path: extManifestPath });
  if (!parsed.ok) throw new PackSpecError(parsed.issues);
  const manifest = parsed.value;
  if (manifest.id !== extId) {
    throw new PackSpecError([issue('id', 'E_EXT_ID', `必须等于目录名 ${extId}`)]);
  }
  if (manifest.requires.packId !== base.manifest.id) {
    throw new PackSpecError([issue('requires.packId', 'E_EXT_REQUIRES', `必须为 ${base.manifest.id}`)]);
  }

  // 扩展 manifest 是子集：只写新增状态，roles 缺省时由基础包补全后再走统一校验。
  const rawSprites = readJson(extDir, manifest.sprites, 'E_EXT_JSON');
  if (!isObject(rawSprites)) {
    throw new PackSpecError([issue(manifest.sprites, 'E_TYPE', 'manifest 必须是对象')]);
  }
  const isAtlas = manifest.sprites === EXT_ATLAS_PATH;
  const extStateKeys = [
    ...Object.keys(isObject(rawSprites.states) ? rawSprites.states : {}),
    ...Object.keys(isObject(rawSprites.sheets) ? rawSprites.sheets : {}),
  ];
  const allStates = [...new Set([...Object.keys(base.manifest.animations), ...extStateKeys])];
  let sprites: SpriteManifestV2;
  if (isAtlas) {
    const atlasResult = validateSingleAtlas(rawSprites, {
      packId: manifest.id,
      states: allStates,
      allowSubset: true,
      requireRoles: false,
    });
    if (!atlasResult.ok) throw new PackSpecError(atlasResult.issues);
    const atlas = atlasResult.value;
    const rel = `sprites/${atlas.atlas.file}`;
    const abs = resolveInside(extDir, rel);
    if (!existsSync(abs)) {
      throw new PackSpecError([issue(rel, 'E_EXT_SHEET', '扩展单图集缺少 atlas.webp')]);
    }
    const header = readPngHeader(abs, rel);
    if (header.width !== atlas.atlas.width || header.height !== atlas.atlas.height) {
      throw new PackSpecError([
        issue(rel, 'E_EXT_PNG', `单图集实际尺寸 ${header.width}×${header.height} 与 atlas.json 不符`),
      ]);
    }
    const converted = singleAtlasToSpriteManifest(atlas, {
      assetKey: `extension:${extId}:${atlas.atlas.file}`,
    });
    sprites = { ...converted, roles: { ...base.sprites.roles } };
  } else {
    const withRoles = {
      ...rawSprites,
      roles: { ...base.sprites.roles, ...(isObject(rawSprites.roles) ? rawSprites.roles : {}) },
    };
    const spriteResult = validateSpriteManifestV2(withRoles, { states: allStates, allowSubset: true });
    if (!spriteResult.ok) throw new PackSpecError(spriteResult.issues);
    sprites = spriteResult.value;
  }

  const crossIssues = validateExtensionAgainstPack(sprites, base.sprites, base.manifest);
  if (crossIssues.length) throw new PackSpecError(crossIssues);

  if (!isAtlas) {
    for (const [state, sheet] of Object.entries(sprites.sheets)) {
      const rel = `sprites/${sheet.file}`;
      const abs = resolveInside(extDir, rel);
      if (!existsSync(abs)) {
        throw new PackSpecError([issue(rel, 'E_EXT_SHEET', `状态 ${state} 缺少 sheet`)]);
      }
      const header = readPngHeader(abs, rel);
      if (header.width !== sheet.width || header.height !== sheet.height) {
        throw new PackSpecError([
          issue(rel, 'E_EXT_PNG', `sheet 实际尺寸 ${header.width}×${header.height} 与 manifest 不符`),
        ]);
      }
    }
  }

  let actions = EMPTY_ACTIONS;
  if (manifest.actions) {
    const result = validateActions(readJson(extDir, manifest.actions, 'E_EXT_ACTION'));
    if (!result.ok) throw new PackSpecError(result.issues);
    actions = result.value;
    for (const action of actions.actions) {
      if (findAction(base.actions.actions, action.id)) {
        throw new PackSpecError([issue(`actions.${action.id}`, 'E_EXT_ACTION', '动作 id 与基础包冲突')]);
      }
    }
  }

  if (manifest.behaviors) {
    for (const key of Object.keys(manifest.behaviors)) {
      if (!ENV_BEHAVIOR_KEYS.has(key)) {
        throw new PackSpecError([issue(`behaviors.${key}`, 'E_EXT_BEHAVIOR', '不允许的 behaviors 覆盖键')]);
      }
    }
  }

  let story: StoryFile | null = null;
  let storyError: string | null = null;
  if (manifest.story) {
    try {
      const parsedStory = validateStory(readJson(extDir, manifest.story, 'E_EXT_STORY', MAX_STORY_BYTES));
      if (!parsedStory.ok) throw new PackSpecError(parsedStory.issues);
      const byId = new Map<string, ActionSpec>();
      for (const action of [...base.actions.actions, ...actions.actions]) byId.set(action.id, action);
      const knownStates = new Set([...Object.keys(base.manifest.animations), ...Object.keys(sprites.states)]);
      parsedStory.value.steps.forEach((step: StoryStep, index: number) => {
        const action = byId.get(step.action);
        if (!action) {
          throw new PackSpecError([issue(`steps.${index}.action`, 'E_STORY_ACTION', `未找到动作 ${step.action}`)]);
        }
        // states 已由 validateActions 保证非空，首项即默认状态。
        const state: string = step.state ?? action.states[0]!;
        if (!action.states.includes(state)) {
          throw new PackSpecError([issue(`steps.${index}.state`, 'E_STORY_STATE', `状态 ${state} 不属于动作 ${step.action}`)]);
        }
        if (!knownStates.has(state)) {
          throw new PackSpecError([issue(`steps.${index}.state`, 'E_STORY_STATE', `状态 ${state} 没有动画`)]);
        }
      });
      story = parsedStory.value;
    } catch (error) {
      // 只有校验类失败才降级；编程错误继续抛出，避免被伪装成剧情问题。
      if (!(error instanceof PackSpecError)) throw error;
      storyError = error instanceof Error ? error.message : String(error);
      story = null;
    }
  }

  return {
    id: extId,
    dir: extDir,
    manifest,
    sprites,
    merged: mergeExtensionManifest(base.sprites, sprites),
    actions,
    personaDir: manifest.persona ? resolveInside(extDir, manifest.persona) : null,
    story,
    storyError,
  };
}
