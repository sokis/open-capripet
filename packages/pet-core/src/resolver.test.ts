import { describe, expect, it } from 'vitest';
import { EnvResolver } from './resolver.ts';
import type { EnvManifest } from '@xpet/pet-spec';

const base = {
  specVersion: 1,
  name: 'x',
  priority: 10,
  when: { weather: ['rain'] },
  override: { animations: { idle: { fps: 12 } } },
} as Omit<EnvManifest, 'id'>;

const rain = { ...base, id: 'rain', minActiveMs: 60000 } as EnvManifest;
const late = {
  ...base,
  id: 'late',
  priority: 20,
  when: { time: [{ from: '23:00', to: '06:00' }] },
  minActiveMs: 60000,
} as EnvManifest;
// 不指定 minActiveMs，用于验证默认 120s 迟滞。
const plain = { ...base, id: 'plain' } as EnvManifest;
// minActiveMs = 0，用于验证立即丢弃。
const zero = { ...base, id: 'zero', minActiveMs: 0 } as EnvManifest;
// 同优先级，用于验证 id 码点序 tie-break。
const zeta = { ...base, id: 'zeta' } as EnvManifest;
const alpha = { ...base, id: 'alpha' } as EnvManifest;

describe('EnvResolver', () => {
  it('sorts by priority then id', () => {
    const resolver = new EnvResolver();
    const out = resolver.resolve([rain, late], { now: new Date(2026, 10, 25, 23, 30), weather: ['rain'] });
    expect(out.map((e) => e.id)).toEqual(['rain', 'late']);
  });

  it('breaks priority ties by id code point order', () => {
    const resolver = new EnvResolver();
    const out = resolver.resolve([zeta, alpha], { now: new Date(2026, 10, 25, 23, 30), weather: ['rain'] });
    expect(out.map((e) => e.id)).toEqual(['alpha', 'zeta']);
  });

  it('holds an active env for minActiveMs after the condition stops matching', () => {
    const resolver = new EnvResolver();
    const t0 = new Date(2026, 10, 25, 23, 30).getTime();
    expect(resolver.resolve([rain], { now: new Date(t0), weather: ['rain'] }).map((e) => e.id)).toEqual(['rain']);
    expect(resolver.resolve([rain], { now: new Date(t0 + 30000), weather: [] }).map((e) => e.id)).toEqual([
      'rain',
    ]);
    expect(resolver.resolve([rain], { now: new Date(t0 + 59999), weather: [] }).map((e) => e.id)).toEqual([
      'rain',
    ]);
  });

  it('drops the env after the hold window', () => {
    const resolver = new EnvResolver();
    const t0 = new Date(2026, 10, 25, 23, 30).getTime();
    resolver.resolve([rain], { now: new Date(t0), weather: ['rain'] });
    const out = resolver.resolve([rain], { now: new Date(t0 + 61000), weather: [] });
    expect(out).toEqual([]);
  });

  it('measures the hold window from the last matching tick', () => {
    const resolver = new EnvResolver();
    const t0 = new Date(2026, 10, 25, 23, 30).getTime();
    resolver.resolve([rain], { now: new Date(t0), weather: ['rain'] });
    resolver.resolve([rain], { now: new Date(t0 + 30000), weather: ['rain'] });
    expect(resolver.resolve([rain], { now: new Date(t0 + 60000), weather: [] }).map((e) => e.id)).toEqual([
      'rain',
    ]);
    expect(resolver.resolve([rain], { now: new Date(t0 + 91000), weather: [] }).map((e) => e.id)).toEqual([]);
  });

  it('uses a 120s default hold when minActiveMs is omitted', () => {
    const resolver = new EnvResolver();
    const t0 = new Date(2026, 10, 25, 23, 30).getTime();
    resolver.resolve([plain], { now: new Date(t0), weather: ['rain'] });
    expect(resolver.resolve([plain], { now: new Date(t0 + 119999), weather: [] }).map((e) => e.id)).toEqual([
      'plain',
    ]);
    expect(resolver.resolve([plain], { now: new Date(t0 + 120000), weather: [] })).toEqual([]);
  });

  it('clears hold state when an env disappears from the input list', () => {
    const resolver = new EnvResolver();
    const t0 = new Date(2026, 10, 25, 23, 30).getTime();
    resolver.resolve([plain], { now: new Date(t0), weather: ['rain'] });
    resolver.resolve([], { now: new Date(t0) });
    expect(resolver.resolve([plain], { now: new Date(t0 + 10000), weather: [] })).toEqual([]);
  });

  it('reset clears hold state', () => {
    const resolver = new EnvResolver();
    const t0 = new Date(2026, 10, 25, 23, 30).getTime();
    resolver.resolve([plain], { now: new Date(t0), weather: ['rain'] });
    resolver.reset();
    expect(resolver.resolve([plain], { now: new Date(t0 + 10000), weather: [] })).toEqual([]);
  });

  it('drops immediately when minActiveMs is 0', () => {
    const resolver = new EnvResolver();
    const t0 = new Date(2026, 10, 25, 23, 30).getTime();
    resolver.resolve([zero], { now: new Date(t0), weather: ['rain'] });
    expect(resolver.resolve([zero], { now: new Date(t0 + 1), weather: [] })).toEqual([]);
  });
});
