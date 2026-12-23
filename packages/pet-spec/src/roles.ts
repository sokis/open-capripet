import { PET_STATES, type PetState } from '@xpet/contracts';
import type { PackManifest } from './types.ts';

export interface StatePlan {
  present: PetState[];
  removed: PetState[];
  dashDisabled: boolean;
}

/**
 * Agent 语义状态缺省时的回退候选链。语义状态是可选的：
 * 包提供对应美术就用自己的，不提供就退回最接近的已有姿态，避免行为静默失效。
 * 顺序由近到远；最后一个兜底是必选的 idle。
 */
export const AGENT_STATE_FALLBACKS: Readonly<Record<string, readonly PetState[]>> = {
  working: ['interact', 'idle'],
  waiting: ['crouch', 'idle'],
  review: ['interact', 'idle'],
  failed: ['idle'],
};

export function agentStateFallbacks(present: Iterable<string>): Record<string, string> {
  const set = new Set(present);
  const out: Record<string, string> = {};
  for (const [state, candidates] of Object.entries(AGENT_STATE_FALLBACKS)) {
    if (set.has(state)) continue;
    const target = candidates.find((candidate) => set.has(candidate));
    if (target) out[state] = target;
  }
  return out;
}

export function planStates(pack: PackManifest): StatePlan {
  const present = Object.keys(pack.animations) as PetState[];
  const removed = PET_STATES.filter((s) => !present.includes(s));
  return {
    present,
    removed: [...removed],
    dashDisabled: !present.includes('dash'),
  };
}
