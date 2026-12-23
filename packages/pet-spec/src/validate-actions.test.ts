import { describe, expect, it } from 'vitest';
import { validateActions } from './validate-actions.ts';

const valid = {
  specVersion: 1,
  actions: [
    { id: 'cheer', label: '欢呼', states: ['cheer'], tags: ['click'] },
    { id: 'nod', label: '应答', states: ['interact'], lines: { interact: ['嗯。'] } },
  ],
};

const codes = (input: unknown): string[] => {
  const r = validateActions(input);
  return r.ok ? [] : r.issues.map((i) => i.code);
};

describe('validateActions', () => {
  it('最小合法目录通过', () => {
    const r = validateActions(valid);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.actions.map((a) => a.id)).toEqual(['cheer', 'nod']);
  });

  it('未知字段被拒', () => {
    const r = validateActions({
      ...valid,
      actions: [{ id: 'cheer', label: '欢呼', states: ['cheer'], foo: 1 }],
    });
    expect(codes({ ...valid, actions: [{ id: 'cheer', label: '欢呼', states: ['cheer'], foo: 1 }] }))
      .toContain('E_ACT_KEY');
    expect(r.ok).toBe(false);
  });

  it('id 重复被拒', () => {
    expect(codes({ ...valid, actions: [valid.actions[0], valid.actions[0]] })).toContain('E_ACT_DUP');
  });

  it('id 格式非法被拒', () => {
    expect(codes({ ...valid, actions: [{ id: 'Bad Id', label: 'x', states: ['cheer'] }] }))
      .toContain('E_ACT_ID');
  });

  it('states 为空被拒', () => {
    expect(codes({ ...valid, actions: [{ id: 'x', label: 'x', states: [] }] })).toContain('E_ACT_STATES');
  });

  it('lines 不是字符串数组被拒', () => {
    expect(codes({
      ...valid,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], lines: { cheer: [1] } }],
    })).toContain('E_ACT_LINES');
  });

  it('空白目录与错误版本被拒', () => {
    expect(codes({ specVersion: 1, actions: [] })).toContain('E_ACT_EMPTY');
    expect(codes({ ...valid, specVersion: 2 })).toContain('E_ACT_VERSION');
  });

  it('ring 是合法标签，未知标签被拒', () => {
    const ok = validateActions({
      specVersion: 1,
      actions: [{ id: 'cheer', label: '欢呼', states: ['cheer'], tags: ['click', 'ring'] }],
    });
    expect(ok.ok).toBe(true);
    expect(codes({
      ...valid,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], tags: ['orbit'] }],
    })).toContain('E_ACT_TAG');
  });

  it('priority / cooldownMs 类型错误被拒', () => {
    expect(codes({
      ...valid,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], priority: 'high' }],
    })).toContain('E_ACT_PRIORITY');
    expect(codes({
      ...valid,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], cooldownMs: -1 }],
    })).toContain('E_ACT_COOLDOWN');
  });
});

describe('validateActions 行为意图字段', () => {
  it('完整的 intents/when/feedback/autonomous 通过', () => {
    const r = validateActions({
      specVersion: 1,
      actions: [{
        id: 'heart', label: '比心', states: ['heart'], tags: ['click'],
        intents: ['play', 'comfort'], autonomous: true, weight: 0.6, maxPerHour: 2,
        when: { scene: ['home', 'leisure'], weather: ['clear', 'rain'], chatPhase: ['open', 'reply'] },
        feedback: { effect: 'comfort', strength: 0.8 },
      }],
    });
    expect(r.ok).toBe(true);
  });

  it('未知意图被拒', () => {
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], intents: ['dance'] }],
    })).toContain('E_ACT_INTENT');
  });

  it('autonomous 但没有 intents 被拒', () => {
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], autonomous: true }],
    })).toContain('E_ACT_AUTONOMOUS');
  });

  it('when 只接受 Context：未知键 / 原始驱力阈值 / 未知天气 / 未知对话拍都被拒', () => {
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], when: { foo: 1 } }],
    })).toContain('E_ACT_WHEN_KEY');
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], when: { boredom: [0.8, 0.2] } }],
    })).toContain('E_ACT_WHEN_KEY');
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], when: { weather: ['hail'] } }],
    })).toContain('E_ACT_WHEN_VALUE');
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], when: { chatPhase: ['idle'] } }],
    })).toContain('E_ACT_WHEN_VALUE');
  });

  it('feedback 只接受效果词表：未知键 / 未知 effect / strength 越界都被拒', () => {
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], feedback: { fame: 1 } }],
    })).toContain('E_ACT_FEEDBACK_KEY');
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], feedback: { effect: 'happy' } }],
    })).toContain('E_ACT_FEEDBACK_VALUE');
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], feedback: { effect: 'comfort', strength: 2 } }],
    })).toContain('E_ACT_FEEDBACK_VALUE');
  });

  it('weight / maxPerHour / roleplay 类型错误被拒', () => {
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], weight: 2 }],
    })).toContain('E_ACT_WEIGHT');
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], maxPerHour: 1.5 }],
    })).toContain('E_ACT_BUDGET');
    expect(codes({
      specVersion: 1,
      actions: [{ id: 'x', label: 'x', states: ['cheer'], roleplay: 'yes' }],
    })).toContain('E_ACT_ROLEPLAY');
  });
});
