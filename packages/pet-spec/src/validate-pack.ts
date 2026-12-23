import { PET_STATES } from '@xpet/contracts';
import { issue, type Issue, type Validation } from './errors.ts';
import { isFacing, isObject, isSafeRelativePath } from './guards.ts';
import { validateDrives } from './drives.ts';
import { validateBehaviorLeaves } from './validate-behaviors.ts';
import { validateTraits } from './traits.ts';
import { validatePersonaMeta } from './validate-persona.ts';
import { validateFrameDurations } from './frame-durations.ts';
import {
  PACK_ID_PATTERN,
  REQUIRED_ROLES,
  REQUIRED_ROLE_STATE,
  SPEC_VERSION,
  type PackManifest,
} from './types.ts';
import { resolveManifestKind } from './kind.ts';

function validateState(raw: Record<string, unknown>, path: string, issues: Issue[]): void {
  if (typeof raw.fps !== 'number' || !Number.isFinite(raw.fps) || raw.fps <= 0) {
    issues.push(issue(`${path}.fps`, 'E_NUMBER', 'fps 必须 > 0'));
  }
  if (typeof raw.loop !== 'boolean') {
    issues.push(issue(`${path}.loop`, 'E_BOOL', 'loop 必须是布尔'));
  }
  if (typeof raw.priority !== 'number' || !Number.isFinite(raw.priority)) {
    issues.push(issue(`${path}.priority`, 'E_NUMBER', 'priority 必须是数字'));
  }
  if (!isFacing(raw.facing)) {
    issues.push(issue(`${path}.facing`, 'E_FACING', 'facing 必须是 front/left/right'));
  }
  if (raw.sheet !== undefined && (typeof raw.sheet !== 'string' || !isSafeRelativePath(raw.sheet))) {
    issues.push(issue(`${path}.sheet`, 'E_PATH', 'sheet 必须是包内相对路径'));
  }
  if (
    raw.moveSpeed !== undefined &&
    (typeof raw.moveSpeed !== 'number' || !Number.isFinite(raw.moveSpeed) || raw.moveSpeed <= 0)
  ) {
    issues.push(issue(`${path}.moveSpeed`, 'E_NUMBER', 'moveSpeed 必须 > 0'));
  }
  if (raw.swim !== undefined) {
    const swim = raw.swim;
    if (
      !isObject(swim) ||
      typeof swim.stridePx !== 'number' ||
      !Number.isFinite(swim.stridePx) ||
      typeof swim.strokesPerLoop !== 'number' ||
      !Number.isFinite(swim.strokesPerLoop)
    ) {
      issues.push(issue(`${path}.swim`, 'E_SWIM', 'swim 需要 stridePx/strokesPerLoop 数字'));
    }
  }
  if (raw.phase !== undefined) {
    const phase = raw.phase;
    if (
      !isObject(phase) ||
      typeof phase.min !== 'number' ||
      !Number.isFinite(phase.min) ||
      typeof phase.max !== 'number' ||
      !Number.isFinite(phase.max) ||
      phase.min > phase.max
    ) {
      issues.push(issue(`${path}.phase`, 'E_PHASE', 'phase 需要数字 min<=max'));
    }
  }
  // 逐帧时长在这里只校验形状（帧数要到图集里才知道）；长度对账在 validate-manifest /
  // single-atlas 里按 sheet 帧数完成。
  validateFrameDurations(raw.frameDurationsMs, `${path}.frameDurationsMs`, issues);
}

export function validatePack(input: unknown, opts?: { path?: string }): Validation<PackManifest> {
  const issues: Issue[] = [];
  if (!isObject(input)) {
    return { ok: false, issues: [issue('', 'E_TYPE', 'pack.json 必须是对象')] };
  }

  const kind = resolveManifestKind(input, 'pack', issues, opts?.path);

  if (input.specVersion !== SPEC_VERSION) {
    issues.push(issue('specVersion', 'E_VERSION', `必须为 ${SPEC_VERSION}`));
  }
  if (typeof input.id !== 'string' || !PACK_ID_PATTERN.test(input.id)) {
    issues.push(issue('id', 'E_ID', '必须匹配 ^[a-z0-9][a-z0-9-]{1,31}$'));
  }
  for (const key of ['name', 'version'] as const) {
    if (typeof input[key] !== 'string' || !input[key]) {
      issues.push(issue(key, 'E_STRING', '必须是非空字符串'));
    }
  }
  if (
    typeof input.runtimeConfigVersion !== 'number' ||
    !Number.isInteger(input.runtimeConfigVersion) ||
    input.runtimeConfigVersion < 1
  ) {
    issues.push(issue('runtimeConfigVersion', 'E_INT', '必须是 >=1 的整数'));
  }
  const canvas = input.canvas;
  if (
    !isObject(canvas) ||
    canvas.width !== 256 ||
    canvas.height !== 256 ||
    typeof canvas.scale !== 'number' ||
    !Number.isFinite(canvas.scale) ||
    canvas.scale <= 0
  ) {
    issues.push(issue('canvas', 'E_CANVAS', 'v1 固定为 256×256，scale 为正数'));
  }
  if (input.anchor !== 'feet-center') {
    issues.push(issue('anchor', 'E_ANCHOR', 'v1 固定为 feet-center'));
  }

  const animations = input.animations;
  if (!isObject(animations) || Object.keys(animations).length === 0) {
    issues.push(issue('animations', 'E_ANIMATIONS', '必须是非空对象'));
  } else {
    for (const [state, raw] of Object.entries(animations)) {
      const path = `animations.${state}`;
      if (!(PET_STATES as readonly string[]).includes(state)) {
        issues.push(issue(path, 'E_STATE', `未知状态 ${state}`));
        continue;
      }
      if (!isObject(raw)) {
        issues.push(issue(path, 'E_TYPE', '必须是对象'));
        continue;
      }
      validateState(raw, path, issues);
      if (raw.next !== undefined && (typeof raw.next !== 'string' || !Object.hasOwn(animations, raw.next))) {
        issues.push(issue(`${path}.next`, 'E_NEXT', 'next 必须指向已存在的状态'));
      }
    }

    for (const role of REQUIRED_ROLES) {
      const state = REQUIRED_ROLE_STATE[role];
      if (!Object.hasOwn(animations, state)) {
        issues.push(issue(`animations.${state}`, 'E_REQUIRED', `缺少必填状态 ${state}`));
      } else {
        const raw = animations[state];
        if (isObject(raw) && raw.role !== role) {
          issues.push(issue(`animations.${state}.role`, 'E_ROLE', `必须为 ${role}`));
        }
      }
    }

    const seenRoles = new Set<string>();
    for (const [state, raw] of Object.entries(animations)) {
      if (!isObject(raw) || raw.role === undefined) continue;
      if (!(PET_STATES as readonly string[]).includes(state)) continue;
      if (typeof raw.role !== 'string' || !(REQUIRED_ROLES as readonly string[]).includes(raw.role)) {
        issues.push(issue(`animations.${state}.role`, 'E_ROLE', 'role 只能是 idle/move/drag/drop'));
      } else if (seenRoles.has(raw.role)) {
        issues.push(issue(`animations.${state}.role`, 'E_ROLE_DUP', `role ${raw.role} 重复`));
      } else {
        seenRoles.add(raw.role);
      }
    }
  }

  issues.push(...validatePersonaMeta(input.persona));

  if (input.behaviors !== undefined && !isObject(input.behaviors)) {
    issues.push(issue('behaviors', 'E_TYPE', '必须是对象'));
  }
  if (isObject(input.behaviors)) {
    const behaviors = input.behaviors;
    for (const key of ['idleTimeoutSec', 'idleBubbleSec', 'sleepAutoWakeSec']) {
      const value = behaviors[key];
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        issues.push(issue(`behaviors.${key}`, 'E_BEHAVIOR', '必须是非负有限数字'));
      }
    }
    // 这四组由 validateBehaviorLeaves 继续校验叶子；先记录已报"必须对象"的组，
    // 交给 helper 时跳过，避免同一问题报两遍。
    const invalidLeafGroups = new Set<string>();
    for (const key of [
      'roam', 'motion', 'micro', 'aware', 'tech', 'systemMonitor',
      'facing', 'transition', 'mood', 'swim', 'drives',
    ]) {
      const value = behaviors[key];
      if (value !== undefined && !isObject(value)) {
        issues.push(issue(`behaviors.${key}`, 'E_BEHAVIOR', '必须是对象'));
        if (key === 'roam' || key === 'motion' || key === 'micro' || key === 'aware') {
          invalidLeafGroups.add(key);
        }
      }
    }
    if (isObject(behaviors.drives)) {
      issues.push(...validateDrives(behaviors.drives, 'behaviors.drives'));
    }
    const leafBehaviors = invalidLeafGroups.size === 0
      ? behaviors
      : Object.fromEntries(Object.entries(behaviors).filter(([key]) => !invalidLeafGroups.has(key)));
    validateBehaviorLeaves(leafBehaviors, 'behaviors', issues);
  }
  issues.push(...validateTraits(input.traits));
  if (input.bubble !== undefined && !isObject(input.bubble)) {
    issues.push(issue('bubble', 'E_TYPE', '必须是对象'));
  }
  if (input.viewSets !== undefined) {
    if (!isObject(input.viewSets) || input.viewSets.enabled !== false) {
      issues.push(issue('viewSets', 'E_VIEWSETS', 'v1 只允许 enabled:false'));
    }
  }

  return issues.length === 0
    ? { ok: true, value: { ...(input as unknown as PackManifest), kind: kind as NonNullable<PackManifest['kind']> } }
    : { ok: false, issues };
}
