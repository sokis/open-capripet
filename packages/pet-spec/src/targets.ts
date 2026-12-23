import { sortEnvs } from './runtime-config.ts';
import type { EnvManifest } from './types.ts';

export interface EnvTargetPolicy {
  packMode: 'pinned' | 'auto';
  activePack: string;
  defaultPack: string;
  skinMode: 'pinned' | 'auto';
  activeSkin: string | null;
}

export interface EnvTargets {
  pack: string;
  skin: string | null;
  /** 被 pinned 策略忽略的情境 id，用于日志留痕。 */
  ignoredPackEnvs: string[];
}

export function resolveEnvTargets(envs: EnvManifest[], policy: EnvTargetPolicy): EnvTargets {
  const sorted = sortEnvs(envs);
  let pack = policy.packMode === 'auto' ? policy.defaultPack : policy.activePack;
  const ignoredPackEnvs: string[] = [];

  if (policy.packMode === 'auto') {
    for (let i = sorted.length - 1; i >= 0; i--) {
      const id = sorted[i]!.override.pack;
      if (id) {
        pack = id;
        break;
      }
    }
  } else {
    for (const env of sorted) {
      if (env.override.pack) ignoredPackEnvs.push(env.id);
    }
  }

  let skin = policy.skinMode === 'pinned' ? policy.activeSkin : null;
  if (policy.skinMode === 'auto') {
    for (let i = sorted.length - 1; i >= 0; i--) {
      const id = sorted[i]!.override.skin;
      if (id) {
        skin = id;
        break;
      }
    }
  }

  return { pack, skin, ignoredPackEnvs };
}
