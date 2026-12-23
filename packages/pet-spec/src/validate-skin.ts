import { issue, type Issue, type Validation } from './errors.ts';
import { isObject, isSafeRelativePath } from './guards.ts';
import {
  PACK_ID_PATTERN,
  SPEC_VERSION,
  type PackManifest,
  type SkinManifest,
  type SpriteManifestV2,
  type SpriteStateMetaV2,
} from './types.ts';
import { resolveManifestKind } from './kind.ts';

const SKIN_SPRITES_PATH = 'sprites/manifest.json';

/** 逐字段比较 swim，避免依赖对象键顺序。两者都缺省视为相同。 */
function sameSwim(
  a: SpriteStateMetaV2['swim'],
  b: SpriteStateMetaV2['swim'],
): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.stridePx === b.stridePx && a.strokesPerLoop === b.strokesPerLoop;
}

export function validateSkin(input: unknown, opts?: { path?: string }): Validation<SkinManifest> {
  const issues: Issue[] = [];
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_TYPE', 'skin.json 必须是对象')] };
  }
  const kind = resolveManifestKind(input, 'skin', issues, opts?.path);

  if (input.specVersion !== SPEC_VERSION) issues.push(issue('specVersion', 'E_VERSION', `必须为 ${SPEC_VERSION}`));
  if (typeof input.id !== 'string' || !PACK_ID_PATTERN.test(input.id)) {
    issues.push(issue('id', 'E_ID', 'id 必须匹配 ^[a-z0-9][a-z0-9-]{1,31}$'));
  }
  if (typeof input.name !== 'string' || !input.name) issues.push(issue('name', 'E_STRING', '必须是非空字符串'));
  if (typeof input.sprites !== 'string' || input.sprites !== SKIN_SPRITES_PATH) {
    issues.push(issue('sprites', 'E_PATH', `必须为 ${SKIN_SPRITES_PATH}`));
  }
  if (input.persona !== undefined && (typeof input.persona !== 'string' || !isSafeRelativePath(input.persona))) {
    issues.push(issue('persona', 'E_PATH', '必须是包内相对路径'));
  }
  return issues.length === 0
    ? { ok: true, value: { ...(input as unknown as SkinManifest), kind: kind as NonNullable<SkinManifest['kind']> } }
    : { ok: false, issues };
}

/**
 * 跨包校验：几何（columns/frameSize/padding/sheetFormat）已由
 * validateSpriteManifestV2 全局强制，这里只守皮肤特有约束——
 * roles 与基础完全一致、状态语义（fps/loop/priority/facing/moveSpeed/swim）不可改。
 */
export function validateSkinAgainstPack(
  skin: SpriteManifestV2,
  base: SpriteManifestV2,
  pack: PackManifest,
): Issue[] {
  const issues: Issue[] = [];
  for (const role of Object.keys(base.roles)) {
    if (skin.roles[role] !== base.roles[role]) {
      issues.push(issue(`roles.${role}`, 'E_SKIN_ROLE', `必须与基础皮肤一致（${base.roles[role]}）`));
    }
  }
  for (const role of Object.keys(skin.roles)) {
    if (!Object.hasOwn(base.roles, role)) {
      issues.push(issue(`roles.${role}`, 'E_SKIN_ROLE', '不得新增基础皮肤没有的角色'));
    }
  }
  for (const state of Object.keys(skin.states)) {
    if (!Object.hasOwn(pack.animations, state)) {
      issues.push(issue(`states.${state}`, 'E_SKIN_STATE', '状态不在包内'));
      continue;
    }
    const meta = skin.states[state]!;
    const baseMeta = base.states[state];
    if (!baseMeta) continue;
    for (const key of ['fps', 'loop', 'priority', 'facing'] as const) {
      if (meta[key] !== baseMeta[key]) {
        issues.push(issue(`states.${state}.${key}`, 'E_SKIN_META', '皮肤不能改动画语义'));
      }
    }
    if ((meta.moveSpeed ?? null) !== (baseMeta.moveSpeed ?? null)) {
      issues.push(issue(`states.${state}.moveSpeed`, 'E_SKIN_META', '皮肤不能改 moveSpeed'));
    }
    if (!sameSwim(meta.swim, baseMeta.swim)) {
      issues.push(issue(`states.${state}.swim`, 'E_SKIN_META', '皮肤不能改 swim'));
    }
  }
  return issues;
}

/**
 * 皮肤覆盖基础 manifest；未覆盖的状态沿用基础包。
 *
 * 合并后的 manifest 混合了基础包与皮肤两个来源的 sheet，不再携带单一
 * 基础包来源指纹，因此显式丢弃 `source`（不重算 digest：pet-spec 无 crypto）。
 */
export function mergeSkinManifest(base: SpriteManifestV2, skin: SpriteManifestV2): SpriteManifestV2 {
  return {
    ...structuredClone(base),
    source: undefined,
    sheets: { ...structuredClone(base.sheets), ...structuredClone(skin.sheets) },
    states: { ...structuredClone(base.states), ...structuredClone(skin.states) },
    roles: { ...base.roles, ...skin.roles },
  };
}
