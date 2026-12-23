import {
  isObject,
  issue,
  PackSpecError,
  validatePack,
  type PackManifest,
  type StateSpec,
} from '@xpet/pet-spec';

type Json = Record<string, unknown>;

// v20 参考/旧 config.json 没有 minFps（运行时默认 16）。capricorn 显式设 8：
// 专注 0.6× 时位移锁相是 12fps，16fps 下限会把脚底抬快约 25% 造成滑步。
// 属于 additive 覆盖（compose.golden 会剥掉 minFps 再与 v20 参考比对）。
const CAPRICORN_MIN_FPS = 8;

function fail(path: string, message: string): never {
  throw new PackSpecError([issue(path, 'E_CONFIG', message)]);
}

// persona 源文件名 → 声明的语言列表：默认语言排第一，其余按字母序；单语言包不声明。
export function languagesFromPersonaNames(names: string[], defaultLanguage: string): string[] {
  const others = new Set<string>();
  for (const name of names) {
    const code = /_([a-z]{2})\.txt$/.exec(name)?.[1];
    if (code && code !== defaultLanguage) others.add(code);
  }
  return [defaultLanguage, ...[...others].sort()];
}

export function buildCapricornPack(config: Json, languages?: string[]): PackManifest {
  if (!isObject(config)) {
    fail('config', 'config 必须是对象');
  }

  const version = config.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    fail('config.version', 'version 必须是 >=1 的整数');
  }

  const petName = config.petName;
  if (typeof petName !== 'string' || !petName) {
    fail('config.petName', 'petName 必须是非空字符串');
  }

  const language = config.language;
  if (typeof language !== 'string' || !language) {
    fail('config.language', 'language 必须是非空字符串');
  }

  const anchor = config.anchor;
  if (typeof anchor !== 'string' || !anchor) {
    fail('config.anchor', 'anchor 必须是非空字符串');
  }

  if (!isObject(config.canvas)) {
    fail('config.canvas', 'canvas 必须是对象');
  }

  if (!isObject(config.animations)) {
    fail('config.animations', 'animations 必须是对象');
  }

  const rawBehaviors = config.behaviors;
  if (rawBehaviors !== undefined && !isObject(rawBehaviors)) {
    fail('behaviors', 'behaviors 必须是对象');
  }
  const baseBehaviors = (rawBehaviors || {}) as Json;
  const baseSwim = isObject(baseBehaviors.swim) ? (baseBehaviors.swim as Json) : {};
  const capricornMinFps = typeof baseSwim.minFps === 'number' ? baseSwim.minFps : CAPRICORN_MIN_FPS;
  const behaviors: Json = {
    ...baseBehaviors,
    swim: { ...baseSwim, minFps: capricornMinFps },
  };

  const sourceAnimations = config.animations as Record<string, Json>;
  const animations: Record<string, StateSpec> = {};

  for (const [state, raw] of Object.entries(sourceAnimations)) {
    const spec = { ...raw, sheet: state } as unknown as StateSpec;
    if (state === 'walk') spec.role = 'move';
    else if (state === 'idle' || state === 'drag' || state === 'drop') spec.role = state;
    animations[state] = spec;
  }

  const pack = {
    kind: 'pack' as const,
    specVersion: 1,
    id: 'capricorn',
    name: petName,
    version: '1.0.0',
    runtimeConfigVersion: version,
    canvas: config.canvas as PackManifest['canvas'],
    anchor,
    animations,
    persona: {
      name: petName,
      language,
      ...(languages && languages.length > 1 ? { languages } : {}),
      dir: 'persona',
    },
    bubble: config.bubble as Record<string, unknown>,
    behaviors,
    viewSets: config.viewSets as Record<string, unknown>,
  };

  const result = validatePack(pack);
  if (!result.ok) {
    throw new PackSpecError(result.issues);
  }
  return result.value;
}
