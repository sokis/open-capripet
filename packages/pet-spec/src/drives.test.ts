import { describe, expect, it } from 'vitest';
import { DRIVE_DEFAULTS, validateDrives } from './drives.ts';

describe('behaviors.drives 校验', () => {
  it('默认值完整', () => {
    expect(DRIVE_DEFAULTS.patience.withdrawAt).toBe(0.4);
    expect(DRIVE_DEFAULTS.overstim.minHits).toBeLessThan(DRIVE_DEFAULTS.overstim.hits);
    expect(DRIVE_DEFAULTS.boredom.riseAfterMs).toBe(45000);
    expect(validateDrives(DRIVE_DEFAULTS)).toEqual([]);
  });
  it('拒绝未知分组/叶子', () => {
    expect(validateDrives({ nope: {} })[0]!.code).toBe('E_DRIVE_KEY');
    expect(validateDrives({ boredom: { nope: 1 } })[0]!.code).toBe('E_DRIVE_KEY');
  });
  it('拒绝非数字与 0..1 越界', () => {
    expect(validateDrives({ patience: { baseCost: 'x' } })[0]!.code).toBe('E_DRIVE_NUMBER');
    expect(validateDrives({ boredom: { chatterAt: 1.2 } })[0]!.code).toBe('E_DRIVE_RANGE');
    expect(validateDrives({ patience: { withdrawAt: -0.1 } })[0]!.code).toBe('E_DRIVE_RANGE');
  });
  it('minHits 不能大于 hits', () => {
    const issues = validateDrives({ overstim: { hits: 2, minHits: 3 } });
    expect(issues.some((i) => i.code === 'E_DRIVE_RANGE')).toBe(true);
  });
  it('拒绝原型链键作为分组', () => {
    expect(validateDrives({ toString: { foo: 1 } }).some((i) => i.code === 'E_DRIVE_KEY')).toBe(true);
    expect(validateDrives(JSON.parse('{"__proto__":{"foo":1}}')).some((i) => i.code === 'E_DRIVE_KEY')).toBe(true);
  });
  it('单侧提供 hits/minHits 时按默认值补齐再判定', () => {
    expect(validateDrives({ overstim: { hits: 1 } }).some((i) => i.code === 'E_DRIVE_RANGE')).toBe(true);
    expect(validateDrives({ overstim: { minHits: 5 } }).some((i) => i.code === 'E_DRIVE_RANGE')).toBe(true);
  });
  it('拒绝非对象与负的成本', () => {
    expect(validateDrives(null).some((i) => i.code === 'E_DRIVE_TYPE')).toBe(true);
    expect(validateDrives([]).some((i) => i.code === 'E_DRIVE_TYPE')).toBe(true);
    expect(validateDrives({ patience: { baseCost: -1 } }).some((i) => i.code === 'E_DRIVE_NUMBER')).toBe(true);
  });
});
