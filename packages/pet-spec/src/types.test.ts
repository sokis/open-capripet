import { describe, expect, it } from 'vitest';
import { PACK_ID_PATTERN, REQUIRED_ROLES } from './types.ts';

describe('pack id', () => {
  it('accepts lowercase kebab ids', () => {
    expect(PACK_ID_PATTERN.test('capricorn')).toBe(true);
    expect(PACK_ID_PATTERN.test('test-pixel')).toBe(true);
  });

  it('rejects uppercase, underscore, leading dash and single char', () => {
    expect(PACK_ID_PATTERN.test('Capricorn')).toBe(false);
    expect(PACK_ID_PATTERN.test('test_pixel')).toBe(false);
    expect(PACK_ID_PATTERN.test('-pixel')).toBe(false);
    expect(PACK_ID_PATTERN.test('a')).toBe(false);
  });

  it('requires the four roles', () => {
    expect([...REQUIRED_ROLES]).toEqual(['idle', 'move', 'drag', 'drop']);
  });
});
