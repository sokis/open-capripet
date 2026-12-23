import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadInteractions, matchInteraction, type InteractionContext } from './interactions.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pet-int-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const rules = [
  {
    id: 'rain-click',
    when: { event: ['click' as const], weather: ['rain' as const], state: ['idle'] },
    do: { bubble: '下雨了' },
  },
  {
    id: 'always-click',
    when: { event: ['click' as const] },
    do: { bubble: '第二条' },
  },
];

const ctx = (patch: Partial<InteractionContext> = {}): InteractionContext => ({
  event: 'click',
  weather: 'rain',
  scene: 'work',
  state: 'idle',
  now: new Date('2026-01-01T10:00:00'),
  ...patch,
});

describe('matchInteraction', () => {
  it('按顺序取第一条命中', () => {
    expect(matchInteraction(rules, ctx())?.id).toBe('rain-click');
    expect(matchInteraction(rules, ctx({ weather: 'clear' }))?.id).toBe('always-click');
    expect(matchInteraction(rules, ctx({ event: 'hover' as never }))).toBeNull();
  });

  it('非命中条件生效', () => {
    expect(matchInteraction(rules, ctx({ state: 'walk', weather: 'clear' }))?.id).toBe('always-click');
  });

  it('时间窗口支持跨午夜', () => {
    const night = [{
      id: 'night', when: { event: ['click' as const], time: [{ from: '22:00', to: '06:00' }] }, do: { bubble: '夜里' },
    }];
    expect(matchInteraction(night, ctx({ now: new Date('2026-01-01T23:10:00') }))?.id).toBe('night');
    expect(matchInteraction(night, ctx({ now: new Date('2026-01-01T12:00:00') }))).toBeNull();
  });
});

describe('loadInteractions', () => {
  it('缺失时返回空规则，非法时抛错', () => {
    const root = tmp();
    expect(loadInteractions(root).rules).toEqual([]);
    writeFileSync(join(root, 'interactions.json'), '{"specVersion":1,"rules":[]}');
    expect(() => loadInteractions(root)).toThrow(/E_INT_RULES|1–50/);
  });
});
