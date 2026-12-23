import { issue, type Issue } from './errors.ts';
import { isObject } from './guards.ts';
import type { PetTraits } from './types.ts';

export const TRAIT_KEYS = [
  'energy',
  'clinginess',
  'curiosity',
  'laziness',
] as const satisfies readonly (keyof PetTraits)[];

const NEUTRAL = 0.5;

export function validateTraits(raw: unknown, path = 'traits'): Issue[] {
  if (raw === undefined) return [];
  if (!isObject(raw)) return [issue(path, 'E_TRAITS', '必须是对象')];
  const issues: Issue[] = [];
  for (const key of TRAIT_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      issues.push(issue(`${path}.${key}`, 'E_TRAITS', '必须是 0–1 的有限数字'));
    }
  }
  return issues;
}

function traitValue(traits: PetTraits, key: keyof PetTraits): number {
  return traits[key] ?? NEUTRAL;
}

const factor = (t: number): number => 0.75 + 0.5 * t;
const damp = (t: number): number => 1.25 - 0.5 * t;

function scale(obj: Record<string, unknown>, key: string, f: number): void {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) return;
  obj[key] = value * f;
}

function scaleArray(obj: Record<string, unknown>, key: string, f: number): void {
  const value = obj[key];
  if (!Array.isArray(value)) return;
  obj[key] = value.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v * f : v));
}

/** 就地修改 buildRuntimeConfig 已克隆的 behaviors；不取整，0 保持 0。 */
export function applyTraits(behaviors: Record<string, unknown>, traits?: PetTraits): void {
  if (!traits) return;
  const energy = factor(traitValue(traits, 'energy'));
  const energyDamp = damp(traitValue(traits, 'energy'));
  const clinginess = factor(traitValue(traits, 'clinginess'));
  const clinginessDamp = damp(traitValue(traits, 'clinginess'));
  const curiosity = factor(traitValue(traits, 'curiosity'));
  const curiosityDamp = damp(traitValue(traits, 'curiosity'));
  const laziness = factor(traitValue(traits, 'laziness'));
  const lazinessDamp = damp(traitValue(traits, 'laziness'));

  if (isObject(behaviors.roam)) {
    scale(behaviors.roam, 'speedScale', energy);
    scale(behaviors.roam, 'stepMin', curiosity);
    scale(behaviors.roam, 'stepMax', curiosity);
    scale(behaviors.roam, 'restMs', laziness);
  }
  if (isObject(behaviors.micro)) {
    scaleArray(behaviors.micro, 'intervalMs', energyDamp);
    scaleArray(behaviors.micro, 'idleActionMs', curiosityDamp);
  }
  if (isObject(behaviors.aware)) {
    scale(behaviors.aware, 'radiusPx', clinginess);
    scale(behaviors.aware, 'nudgeCooldownMs', clinginessDamp);
  }
  scale(behaviors, 'idleTimeoutSec', lazinessDamp);
}
