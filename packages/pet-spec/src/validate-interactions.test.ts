import { describe, expect, it } from 'vitest';
import { validateInteractions } from './validate-interactions.ts';

const valid = {
  specVersion: 1,
  rules: [
    {
      id: 'rain-click',
      when: { event: ['click'], weather: ['rain'], state: ['idle'] },
      do: { bubble: '下雨了', tone: 'calm', play: 'greet' },
    },
  ],
};

const codes = (input: unknown): string[] => {
  const r = validateInteractions(input);
  return r.ok ? [] : r.issues.map((i) => i.code);
};

describe('validateInteractions', () => {
  it('接受合法规则', () => {
    const r = validateInteractions(valid);
    expect(r.ok).toBe(true);
  });

  it('拒绝未知事件与天气', () => {
    expect(codes({ ...valid, rules: [{ ...valid.rules[0], when: { event: ['hover'] } }] }))
      .toContain('E_INT_WHEN');
    expect(codes({ ...valid, rules: [{ ...valid.rules[0], when: { weather: ['fog'] } }] }))
      .toContain('E_INT_WHEN');
  });

  it('拒绝重复 id 与未知状态', () => {
    expect(codes({
      ...valid,
      rules: [valid.rules[0], { ...valid.rules[0] }],
    })).toContain('E_INT_ID');
    expect(codes({ ...valid, rules: [{ ...valid.rules[0], do: { play: 'dance' } }] }))
      .toContain('E_INT_DO');
  });

  it('拒绝空动作与超长气泡', () => {
    expect(codes({ ...valid, rules: [{ ...valid.rules[0], do: {} }] })).toContain('E_INT_DO');
    expect(codes({ ...valid, rules: [{ ...valid.rules[0], do: { bubble: 'x'.repeat(201) } }] }))
      .toContain('E_INT_DO');
  });

  it('校验时间窗口与任务字段', () => {
    expect(codes({ ...valid, rules: [{ ...valid.rules[0], when: { time: [{ from: '25:00', to: '09:00' }] } }] }))
      .toContain('E_INT_WHEN');
    expect(codes({ ...valid, rules: [{ ...valid.rules[0], do: { task: { title: '' } } }] }))
      .toContain('E_INT_DO');
    expect(codes({ ...valid, rules: [{ ...valid.rules[0], do: { task: { title: '喝水', dueMin: 0 } } }] }))
      .toContain('E_INT_DO');
  });
});
