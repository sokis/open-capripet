import { describe, expect, it } from 'vitest';
import {
  MAX_STORY_BEATS, MAX_STORY_LINE, MAX_STORY_LINES_PER_BEAT, MAX_STORY_STEPS,
  STORY_SPEC_VERSION, validateStory,
} from './validate-story.ts';

const valid = {
  specVersion: 1,
  intro: '深海的力量在沉睡。',
  steps: [
    { action: 'poseidon', line: '我是海王。', holdMs: 2400 },
    { action: 'surf', state: 'surf' },
  ],
};

describe('validateStory', () => {
  it('accepts a valid story', () => {
    const result = validateStory(valid);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.intro).toBe(valid.intro);
      expect(result.value.steps.length).toBe(2);
      expect(result.value.steps[0]!.action).toBe('poseidon');
    }
  });

  it('rejects a non-object', () => {
    const result = validateStory('x');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]!.code).toBe('E_STORY_JSON');
  });

  it('rejects a wrong specVersion', () => {
    const result = validateStory({ ...valid, specVersion: 3 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]!.code).toBe('E_STORY_VERSION');
    // v2 只接受 beats[]：缺 beats 必须报 E_STORY_BEATS，不能静默通过。
    const fake = validateStory({ specVersion: 2, intro: '只有简介没有拍' });
    expect(fake.ok).toBe(false);
    if (!fake.ok) expect(fake.issues[0]!.code).toBe('E_STORY_BEATS');
    // 拿 v1 的 steps 冒充 v2 也不行（steps 是 v2 的未知字段）
    expect(validateStory({ ...valid, specVersion: 2 }).ok).toBe(false);
  });

  it('rejects empty steps and too many steps', () => {
    expect(validateStory({ ...valid, steps: [] }).ok).toBe(false);
    const many = Array.from({ length: MAX_STORY_STEPS + 1 }, () => ({ action: 'a' }));
    expect(validateStory({ ...valid, steps: many }).ok).toBe(false);
  });

  it('rejects an over-long intro and line', () => {
    expect(validateStory({ ...valid, intro: '说'.repeat(281) }).ok).toBe(false);
    expect(validateStory({ ...valid, steps: [{ action: 'a', line: '说'.repeat(81) }] }).ok).toBe(false);
  });

  it('rejects multiline lines and bad holdMs', () => {
    expect(validateStory({ ...valid, steps: [{ action: 'a', line: '一\n二' }] }).ok).toBe(false);
    expect(validateStory({ ...valid, steps: [{ action: 'a', holdMs: 100 }] }).ok).toBe(false);
    expect(validateStory({ ...valid, steps: [{ action: 'a', holdMs: 13000 }] }).ok).toBe(false);
  });

  it('rejects unknown keys', () => {
    const result = validateStory({ ...valid, extra: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]!.code).toBe('E_STORY_KEY');
  });

  it('rejects unknown step keys', () => {
    const result = validateStory({ ...valid, steps: [{ action: 'a', foo: 1 }] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.some((i) => i.code === 'E_STORY_KEY')).toBe(true);
  });

  it('rejects a non-object step', () => {
    const result = validateStory({ ...valid, steps: [null] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]!.code).toBe('E_STORY_STEP');
  });

  // ---------- v2（2026-12-08 剧情系统） ----------

  const v2 = {
    specVersion: 2,
    id: 'return-to-sea',
    title: '回海',
    intro: '潮水退去前，海底传来一声呼唤。',
    when: { scene: ['home', 'leisure'], weather: ['clear', 'rain'] },
    beats: [
      {
        id: 'open',
        lines: [
          { who: 'narration', text: '潮水退去前，海底传来一声呼唤。' },
          { who: 'pet', text: '三叉戟，听我号令！' },
        ],
        action: 'poseidon',
        state: 'poseidon',
        holdMs: 4000,
        waitMs: 900,
        skipIfSeen: true,
      },
      {
        id: 'hook',
        when: { weather: ['rain'] },
        lines: [{ who: 'pet', text: '下雨了，海里更热闹。' }],
      },
    ],
    end: { lines: [{ who: 'pet', text: '下次再带你去海底。' }] },
  };

  it('accepts a v2 story and keeps a v1-compatible steps projection', () => {
    const result = validateStory(v2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.specVersion).toBe(STORY_SPEC_VERSION);
    expect(result.value.id).toBe('return-to-sea');
    expect(result.value.title).toBe('回海');
    expect(result.value.beats.length).toBe(2);
    expect(result.value.beats[0]!.lines.length).toBe(2);
    expect(result.value.beats[1]!.when).toEqual({ weather: ['rain'] });
    // 只有带 action 的拍进 steps 投影，旧面板/旧宿主照旧能播
    expect(result.value.steps.length).toBe(1);
    expect(result.value.steps[0]!.action).toBe('poseidon');
    expect(result.value.steps[0]!.line).toBe('三叉戟，听我号令！');
  });

  it('normalizes v1 steps into beats', () => {
    const result = validateStory(valid);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.specVersion).toBe(STORY_SPEC_VERSION);
    expect(result.value.beats.length).toBe(2);
    expect(result.value.beats[0]!.lines).toEqual([{ who: 'pet', text: '我是海王。' }]);
    expect(result.value.beats[1]!.action).toBe('surf');
    expect(result.value.beats[1]!.lines).toEqual([]);
    // 旧投影仍在
    expect(result.value.steps[0]!.line).toBe('我是海王。');
  });

  it('rejects bad v2 beats', () => {
    const empty = validateStory({ ...v2, beats: [] });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.issues[0]!.code).toBe('E_STORY_BEATS');

    const tooMany = validateStory({
      ...v2,
      beats: Array.from({ length: MAX_STORY_BEATS + 1 }, (_, i) => ({ id: `b${i}`, lines: [{ text: '说' }] })),
    });
    expect(tooMany.ok).toBe(false);

    // 一拍既没台词也没动作 = 空拍
    const blank = validateStory({ ...v2, beats: [{ id: 'x' }] });
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.issues.some((i) => i.code === 'E_STORY_BEAT_EMPTY')).toBe(true);

    // 重复 id
    const dup = validateStory({
      ...v2,
      beats: [{ id: 'a', lines: [{ text: '一' }] }, { id: 'a', lines: [{ text: '二' }] }],
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.issues.some((i) => i.code === 'E_STORY_BEAT_ID')).toBe(true);

    // 台词过长 / 多行 / 行数超上限 / who 非法
    const longLine = validateStory({ ...v2, beats: [{ lines: [{ text: '说'.repeat(MAX_STORY_LINE + 1) }] }] });
    expect(longLine.ok).toBe(false);
    const multi = validateStory({ ...v2, beats: [{ lines: [{ text: '一\n二' }] }] });
    expect(multi.ok).toBe(false);
    const manyLines = validateStory({
      ...v2,
      beats: [{ lines: Array.from({ length: MAX_STORY_LINES_PER_BEAT + 1 }, () => ({ text: '说' })) }],
    });
    expect(manyLines.ok).toBe(false);
    const badWho = validateStory({ ...v2, beats: [{ lines: [{ who: 'narrator', text: '说' }] }] });
    expect(badWho.ok).toBe(false);
    if (!badWho.ok) expect(badWho.issues.some((i) => i.code === 'E_STORY_WHO')).toBe(true);
  });

  it('validates v2 conditions and timing fields', () => {
    const badScene = validateStory({ ...v2, when: { scene: ['office'] } });
    expect(badScene.ok).toBe(false);
    if (!badScene.ok) expect(badScene.issues.some((i) => i.code === 'E_STORY_WHEN')).toBe(true);

    // Mind 字段不是内容能读的东西
    const mind = validateStory({ ...v2, when: { boredom: [0.5] } });
    expect(mind.ok).toBe(false);

    const badWait = validateStory({ ...v2, beats: [{ lines: [{ text: '说' }], waitMs: 9000 }] });
    expect(badWait.ok).toBe(false);
    if (!badWait.ok) expect(badWait.issues.some((i) => i.code === 'E_STORY_WAIT')).toBe(true);

    // holdMs / state 只在有 action 时有意义
    const holdNoAction = validateStory({ ...v2, beats: [{ lines: [{ text: '说' }], holdMs: 2000 }] });
    expect(holdNoAction.ok).toBe(false);
    const stateNoAction = validateStory({ ...v2, beats: [{ lines: [{ text: '说' }], state: 'idle' }] });
    expect(stateNoAction.ok).toBe(false);
  });

  it('keeps end lines and rejects an empty end', () => {
    const empty = validateStory({ ...v2, end: { lines: [] } });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.issues.some((i) => i.code === 'E_STORY_END')).toBe(true);
  });

  it('rejects non-finite holdMs', () => {
    const nan = validateStory({ ...valid, steps: [{ action: 'a', holdMs: Number.NaN }] });
    expect(nan.ok).toBe(false);
    if (!nan.ok) expect(nan.issues[0]!.code).toBe('E_STORY_HOLD');
    const inf = validateStory({ ...valid, steps: [{ action: 'a', holdMs: Number.POSITIVE_INFINITY }] });
    expect(inf.ok).toBe(false);
    if (!inf.ok) expect(inf.issues[0]!.code).toBe('E_STORY_HOLD');
  });
});
