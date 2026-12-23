import { describe, expect, it } from 'vitest';
import { validatePersonaFiles, validatePersonaMeta } from './validate-persona.ts';

const ok = { name: '方块', language: 'zh', dir: 'persona' };

describe('validatePersonaMeta', () => {
  it('接受最小与多语言', () => {
    expect(validatePersonaMeta(ok)).toEqual([]);
    expect(validatePersonaMeta({ ...ok, address: '主人', languages: ['zh', 'en'] })).toEqual([]);
  });

  it('拒绝非对象', () => {
    expect(validatePersonaMeta(null)).toEqual([
      { path: 'persona', code: 'E_PERSONA', message: '必须是对象' },
    ]);
  });

  it('拒绝非法语言码', () => {
    expect(validatePersonaMeta({ ...ok, language: 'ZH' })).toEqual([
      { path: 'persona.language', code: 'E_PERSONA', message: '必须是两位小写语言码' },
    ]);
  });

  it('拒绝 languages 不含默认语言', () => {
    expect(validatePersonaMeta({ ...ok, languages: ['en'] })).toEqual([
      { path: 'persona.languages', code: 'E_PERSONA', message: '必须包含默认 language' },
    ]);
  });

  it('拒绝 languages 重复', () => {
    expect(validatePersonaMeta({ ...ok, languages: ['zh', 'zh'] })).toEqual([
      { path: 'persona.languages', code: 'E_PERSONA', message: '不能重复' },
    ]);
  });

  it('拒绝 languages 含非法语言码元素', () => {
    expect(validatePersonaMeta({ ...ok, languages: ['zh', 'EN'] })).toEqual([
      { path: 'persona.languages', code: 'E_PERSONA', message: '每项必须是两位小写语言码' },
    ]);
  });

  it('拒绝非数组与空数组 languages', () => {
    expect(validatePersonaMeta({ ...ok, languages: 'zh' })).toEqual([
      { path: 'persona.languages', code: 'E_PERSONA', message: '必须是非空数组' },
    ]);
    expect(validatePersonaMeta({ ...ok, languages: [] })).toEqual([
      { path: 'persona.languages', code: 'E_PERSONA', message: '必须是非空数组' },
    ]);
  });

  it('拒绝空 address', () => {
    expect(validatePersonaMeta({ ...ok, address: '' })).toEqual([
      { path: 'persona.address', code: 'E_PERSONA', message: '必须是非空字符串' },
    ]);
  });

  it('persona.dir 沿用路径安全族 E_PATH', () => {
    expect(validatePersonaMeta({ ...ok, dir: '../evil' })).toEqual([
      { path: 'persona.dir', code: 'E_PATH', message: '必须是包内相对路径' },
    ]);
    // '.' 会被拼成 ./idle.txt，与文件清单永不相等，直接拒绝以免误导
    expect(validatePersonaMeta({ ...ok, dir: '.' })).toEqual([
      { path: 'persona.dir', code: 'E_PATH', message: '必须是包内相对路径' },
    ]);
  });
});

describe('validatePersonaFiles', () => {
  const persona = { name: '方块', language: 'zh', languages: ['zh', 'en'], dir: 'persona' };
  const states = ['idle', 'walk'];

  it('齐全通过', () => {
    const files = ['persona/idle.txt', 'persona/idle_en.txt', 'persona/walk.txt', 'persona/walk_en.txt'];
    expect(validatePersonaFiles(persona, states, files)).toEqual([]);
  });

  it('缺文件报精确路径', () => {
    const issues = validatePersonaFiles(persona, states, ['persona/idle.txt']);
    expect(issues.map((i) => i.path).sort()).toEqual([
      'persona/idle_en.txt', 'persona/walk.txt', 'persona/walk_en.txt',
    ]);
    expect(issues.every((i) => i.code === 'E_PERSONA_MISSING')).toBe(true);
  });

  it('默认语言文件无后缀', () => {
    const p = { ...persona, languages: ['zh'] };
    expect(validatePersonaFiles(p, ['idle'], ['persona/idle.txt'])).toEqual([]);
  });

  it('languages 缺省等价 [language]', () => {
    const p = { name: '方块', language: 'zh', dir: 'persona' };
    expect(validatePersonaFiles(p, ['idle'], ['persona/idle.txt'])).toEqual([]);
    expect(validatePersonaFiles(p, ['idle'], [])).toEqual([
      { path: 'persona/idle.txt', code: 'E_PERSONA_MISSING', message: '缺少 zh 语言的状态 idle 台词' },
    ]);
    expect(validatePersonaFiles(p, ['idle'], ['persona/idle_en.txt'])).toEqual([
      { path: 'persona/idle.txt', code: 'E_PERSONA_MISSING', message: '缺少 zh 语言的状态 idle 台词' },
    ]);
  });
});
