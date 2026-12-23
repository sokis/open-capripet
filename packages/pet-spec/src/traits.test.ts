import { describe, expect, it } from 'vitest';
import { applyTraits, validateTraits } from './traits.ts';

const base = () => ({
  idleTimeoutSec: 8,
  roam: { speedScale: 1.9, stepMin: 150, stepMax: 460, restMs: 1600 },
  micro: { intervalMs: [1500, 3600], idleActionMs: [5500, 13000] },
  aware: { radiusPx: 3.2, nudgeCooldownMs: 22000 },
});

describe('validateTraits', () => {
  it('接受 undefined 与边界值', () => {
    expect(validateTraits(undefined)).toEqual([]);
    expect(validateTraits({ energy: 0, laziness: 1 })).toEqual([]);
  });

  it('忽略未知键（前向兼容）', () => {
    expect(validateTraits({ playfulness: 2 })).toEqual([]);
  });

  it('拒绝非对象、越界、非数字', () => {
    expect(validateTraits(null)[0]?.code).toBe('E_TRAITS');
    const issues = validateTraits({ energy: -0.1, curiosity: 1.1, clinginess: 'x' });
    expect(issues.map((i) => i.path)).toEqual([
      'traits.energy',
      'traits.clinginess',
      'traits.curiosity',
    ]);
    expect(issues.every((i) => i.code === 'E_TRAITS')).toBe(true);
  });
});

describe('applyTraits', () => {
  it('没有 traits 时完全不改', () => {
    const b = base();
    const before = structuredClone(b);
    applyTraits(b, undefined);
    expect(b).toStrictEqual(before);
  });

  it('全 0.5 与不填严格相等', () => {
    const b = base();
    const before = structuredClone(b);
    applyTraits(b, { energy: 0.5, clinginess: 0.5, curiosity: 0.5, laziness: 0.5 });
    expect(b).toStrictEqual(before);
  });

  it('高性格按既定方向缩放', () => {
    const b = base();
    applyTraits(b, { energy: 1, clinginess: 1, curiosity: 1, laziness: 1 });
    expect(b.roam.speedScale).toBeCloseTo(2.375);
    expect(b.roam.stepMin).toBeCloseTo(187.5);
    expect(b.roam.stepMax).toBeCloseTo(575);
    expect(b.roam.restMs).toBeCloseTo(2000);
    expect(b.micro.intervalMs).toEqual([1125, 2700]);
    expect(b.micro.idleActionMs).toEqual([4125, 9750]);
    expect(b.aware.radiusPx).toBeCloseTo(4);
    expect(b.aware.nudgeCooldownMs).toBeCloseTo(16500);
    expect(b.idleTimeoutSec).toBeCloseTo(6);
  });

  it('trait 值 0 走 factor=0.75 / damp=1.25，而不是被当成缺省', () => {
    const b = base();
    applyTraits(b, { energy: 0, clinginess: 0, curiosity: 0, laziness: 0 });
    expect(b.roam.speedScale).toBeCloseTo(1.425);
    expect(b.micro.intervalMs).toEqual([1875, 4500]);
    expect(b.micro.idleActionMs).toEqual([6875, 16250]);
    expect(b.aware.radiusPx).toBeCloseTo(2.4);
    expect(b.aware.nudgeCooldownMs).toBeCloseTo(27500);
    expect(b.roam.stepMin).toBeCloseTo(112.5);
    expect(b.roam.stepMax).toBeCloseTo(345);
    expect(b.roam.restMs).toBeCloseTo(1200);
    expect(b.idleTimeoutSec).toBeCloseTo(10);
  });

  it('energy 只改 roam.speedScale 与 micro.intervalMs', () => {
    const b = base();
    applyTraits(b, { energy: 1 });
    expect(b.roam.speedScale).toBeCloseTo(2.375);
    expect(b.micro.intervalMs).toEqual([1125, 2700]);
    expect(b.micro.idleActionMs).toEqual(base().micro.idleActionMs);
    expect(b.roam.stepMin).toBe(base().roam.stepMin);
    expect(b.roam.restMs).toBe(base().roam.restMs);
    expect(b.aware.radiusPx).toBe(base().aware.radiusPx);
    expect(b.aware.nudgeCooldownMs).toBe(base().aware.nudgeCooldownMs);
    expect(b.idleTimeoutSec).toBe(base().idleTimeoutSec);
  });

  it('clinginess 只改 aware.radiusPx 与 nudgeCooldownMs', () => {
    const b = base();
    applyTraits(b, { clinginess: 1 });
    expect(b.aware.radiusPx).toBeCloseTo(4);
    expect(b.aware.nudgeCooldownMs).toBeCloseTo(16500);
    expect(b.roam.speedScale).toBe(base().roam.speedScale);
    expect(b.micro.intervalMs).toEqual(base().micro.intervalMs);
    expect(b.idleTimeoutSec).toBe(base().idleTimeoutSec);
  });

  it('curiosity 只改 roam.stepMin/stepMax 与 micro.idleActionMs', () => {
    const b = base();
    applyTraits(b, { curiosity: 1 });
    expect(b.roam.stepMin).toBeCloseTo(187.5);
    expect(b.roam.stepMax).toBeCloseTo(575);
    expect(b.micro.idleActionMs).toEqual([4125, 9750]);
    expect(b.roam.speedScale).toBe(base().roam.speedScale);
    expect(b.aware.radiusPx).toBe(base().aware.radiusPx);
    expect(b.idleTimeoutSec).toBe(base().idleTimeoutSec);
  });

  it('laziness 只改 idleTimeoutSec 与 roam.restMs', () => {
    const b = base();
    applyTraits(b, { laziness: 1 });
    expect(b.idleTimeoutSec).toBeCloseTo(6);
    expect(b.roam.restMs).toBeCloseTo(2000);
    expect(b.roam.speedScale).toBe(base().roam.speedScale);
    expect(b.micro.intervalMs).toEqual(base().micro.intervalMs);
    expect(b.aware.radiusPx).toBe(base().aware.radiusPx);
  });

  it('非数字键与混合数组元素保持不变', () => {
    const b = {
      idleTimeoutSec: Number.NaN,
      roam: { speedScale: 'x' },
      micro: { intervalMs: [1500, '3600'], idleActionMs: [5500, 13000] },
      aware: {},
    } as unknown as Record<string, unknown>;
    applyTraits(b, { energy: 1, curiosity: 1, laziness: 1 });
    expect(b.roam).toEqual({ speedScale: 'x' });
    expect((b.micro as Record<string, unknown>).intervalMs).toEqual([1125, '3600']);
    expect(Number.isNaN(b.idleTimeoutSec)).toBe(true);
  });

  it('idleTimeoutSec=0 保持 0（禁用语义）', () => {
    const b = base();
    b.idleTimeoutSec = 0;
    applyTraits(b, { laziness: 1 });
    expect(b.idleTimeoutSec).toBe(0);
  });

  it('单键缺省按中性处理', () => {
    const b = base();
    const before = structuredClone(b);
    applyTraits(b, { energy: 1 });
    expect(b.micro.idleActionMs).toEqual(before.micro.idleActionMs);
    expect(b.aware.radiusPx).toBe(before.aware.radiusPx);
    expect(b.idleTimeoutSec).toBe(before.idleTimeoutSec);
  });
});
