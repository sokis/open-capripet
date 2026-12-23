import { issue, type Issue, type Validation } from './errors.ts';
import { isObject, isSafeRelativePath } from './guards.ts';
import {
  PACK_ID_PATTERN,
  SPEC_VERSION,
  type ExtensionManifest,
  type PackManifest,
  type SpriteManifestV2,
} from './types.ts';
import { resolveManifestKind } from './kind.ts';

export const EXT_MANIFEST_PATH = 'sprites/manifest.json';
export const EXT_ATLAS_PATH = 'sprites/atlas.json';
const EXT_SPRITES_PATHS = new Set([EXT_MANIFEST_PATH, EXT_ATLAS_PATH]);

/** 校验扩展包清单 extension.json。目录名与 id 的一致性由加载层负责。 */
export function validateExtension(input: unknown, opts?: { path?: string }): Validation<ExtensionManifest> {
  const issues: Issue[] = [];
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_TYPE', 'extension.json 必须是对象')] };
  }
  const kind = resolveManifestKind(input, 'extension', issues, opts?.path);

  if (input.specVersion !== SPEC_VERSION) issues.push(issue('specVersion', 'E_VERSION', `必须为 ${SPEC_VERSION}`));
  if (typeof input.id !== 'string' || !PACK_ID_PATTERN.test(input.id)) {
    issues.push(issue('id', 'E_ID', 'id 必须匹配 ^[a-z0-9][a-z0-9-]{1,31}$'));
  }
  if (typeof input.name !== 'string' || !input.name) issues.push(issue('name', 'E_STRING', '必须是非空字符串'));
  if (typeof input.version !== 'string' || !input.version) {
    issues.push(issue('version', 'E_STRING', '必须是非空字符串'));
  }
  const requires = input.requires;
  if (!isObject(requires) || typeof requires.packId !== 'string' || !PACK_ID_PATTERN.test(requires.packId)) {
    issues.push(issue('requires.packId', 'E_EXT_REQUIRES', '必须声明合法的基础包 packId'));
  }
  if (typeof input.sprites !== 'string' || !EXT_SPRITES_PATHS.has(input.sprites)) {
    issues.push(issue('sprites', 'E_PATH', `必须为 ${EXT_MANIFEST_PATH} 或 ${EXT_ATLAS_PATH}`));
  }
  if (input.persona !== undefined && (typeof input.persona !== 'string' || !isSafeRelativePath(input.persona))) {
    issues.push(issue('persona', 'E_PATH', '必须是包内相对路径'));
  }
  if (input.actions !== undefined && (typeof input.actions !== 'string' || !isSafeRelativePath(input.actions))) {
    issues.push(issue('actions', 'E_PATH', '必须是包内相对路径'));
  }
  if (input.story !== undefined && (typeof input.story !== 'string' || !isSafeRelativePath(input.story))) {
    issues.push(issue('story', 'E_PATH', '必须是包内相对路径'));
  }
  if (input.behaviors !== undefined && !isObject(input.behaviors)) {
    issues.push(issue('behaviors', 'E_TYPE', '必须是对象'));
  }
  return issues.length === 0
    ? { ok: true, value: { ...(input as unknown as ExtensionManifest), kind: kind as NonNullable<ExtensionManifest['kind']> } }
    : { ok: false, issues };
}

/**
 * 跨包校验：扩展与基础包的关系约束。
 * - 扩展只能**新增**状态，不得占用基础包已有状态 id；
 * - 不得新增或修改基础角色（roles 由基础包继承）；
 * - 几何（frameSize/columns/padding）必须与基础包一致，sheet 才能拼进同一套协议根。
 */
export function validateExtensionAgainstPack(
  ext: SpriteManifestV2,
  base: SpriteManifestV2,
  pack: PackManifest,
): Issue[] {
  const issues: Issue[] = [];
  for (const state of Object.keys(ext.states)) {
    if (Object.hasOwn(pack.animations, state) || Object.hasOwn(base.states, state)) {
      issues.push(issue(`states.${state}`, 'E_EXT_STATE_EXISTS', '状态已存在于基础包，扩展只能新增状态'));
    }
  }
  for (const role of Object.keys(ext.roles)) {
    if (!Object.hasOwn(base.roles, role) || ext.roles[role] !== base.roles[role]) {
      issues.push(issue(`roles.${role}`, 'E_EXT_ROLE', '不得新增或修改基础角色'));
    }
  }
  if (ext.frameSize.w !== base.frameSize.w || ext.frameSize.h !== base.frameSize.h) {
    issues.push(issue('frameSize', 'E_EXT_GEOMETRY', '帧尺寸必须与基础包一致'));
  }
  if (ext.columns !== base.columns) issues.push(issue('columns', 'E_EXT_GEOMETRY', '列数必须与基础包一致'));
  if (ext.padding !== base.padding) issues.push(issue('padding', 'E_EXT_GEOMETRY', 'padding 必须与基础包一致'));
  return issues;
}

/**
 * 把扩展的新增状态并入基础 manifest；roles 沿用基础包，`source` 因来源混合而丢弃。
 * 调用前必须已通过 validateExtensionAgainstPack（确保无状态冲突）。
 */
export function mergeExtensionManifest(base: SpriteManifestV2, ext: SpriteManifestV2): SpriteManifestV2 {
  return {
    ...structuredClone(base),
    source: undefined,
    sheets: { ...structuredClone(base.sheets), ...structuredClone(ext.sheets) },
    states: { ...structuredClone(base.states), ...structuredClone(ext.states) },
    roles: { ...base.roles },
  };
}
