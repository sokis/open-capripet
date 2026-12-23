import { describe, expect, it } from 'vitest';
import {
  defaultsOf,
  normalizeSettingValue,
  normalizeSettings,
  validateSettingsSchema,
  type PluginSettingField,
} from './settings.ts';

const numberField: PluginSettingField = {
  key: 'threshold', label: '温度阈值', type: 'number',
  default: 50, min: 0, max: 100, step: 5,
};

const selectField: PluginSettingField = {
  key: 'interval', label: '提醒间隔', type: 'select', default: '30',
  options: [{ value: '10', label: '10 分钟' }, { value: '30', label: '30 分钟' }],
};

describe('validateSettingsSchema', () => {
  it('接受合法 schema 与缺省 settings', () => {
    expect(validateSettingsSchema(undefined)).toEqual([]);
    expect(validateSettingsSchema([
      { key: 'quiet', label: '静默', type: 'boolean', default: false },
      numberField,
      selectField,
      { key: 'note', label: '备注', type: 'text', default: '', maxLength: 40 },
    ])).toEqual([]);
  });

  it('拒绝非数组、超限、重复 key 与非法 key', () => {
    expect(validateSettingsSchema({})[0]?.code).toBe('E_PLUGIN_SETTINGS');
    expect(validateSettingsSchema(Array.from({ length: 13 }, (_, i) => ({
      key: `k${i}`, label: 'x', type: 'boolean', default: false,
    })))[0]?.code).toBe('E_PLUGIN_SETTINGS');
    expect(validateSettingsSchema([
      { key: 'same', label: 'a', type: 'boolean', default: false },
      { key: 'same', label: 'b', type: 'boolean', default: false },
    ])[0]?.code).toBe('E_PLUGIN_SETTINGS');
    expect(validateSettingsSchema([
      { key: 'Bad Key', label: 'a', type: 'boolean', default: false },
    ])[0]?.field).toBe('settings[0].key');
    // camelCase key 合法（focus-timer 的 focusMinutes/breakMinutes）。
    expect(validateSettingsSchema([
      { key: 'focusMinutes', label: '专注时长', type: 'select', default: '25', options: [{ value: '25', label: '25 分钟' }, { value: '45', label: '45 分钟' }] },
      { key: 'breakMinutes', label: '休息时长', type: 'number', default: 5 },
    ])).toEqual([]);
  });

  it('拒绝类型不匹配与越界默认值', () => {
    expect(validateSettingsSchema([
      { key: 'a', label: 'a', type: 'boolean', default: 'no' },
    ])[0]?.code).toBe('E_PLUGIN_SETTINGS');
    expect(validateSettingsSchema([
      { key: 'a', label: 'a', type: 'number', default: 200, min: 0, max: 100 },
    ])[0]?.code).toBe('E_PLUGIN_SETTINGS');
    expect(validateSettingsSchema([
      { key: 'a', label: 'a', type: 'number', default: 1, min: 10, max: 0 },
    ])[0]?.code).toBe('E_PLUGIN_SETTINGS');
    expect(validateSettingsSchema([
      { key: 'a', label: 'a', type: 'number', default: 1, step: 0 },
    ])[0]?.code).toBe('E_PLUGIN_SETTINGS');
  });

  it('拒绝非法 select 与文本长度', () => {
    expect(validateSettingsSchema([
      { key: 'a', label: 'a', type: 'select', default: '9', options: [{ value: '1', label: '一' }, { value: '2', label: '二' }] },
    ])[0]?.code).toBe('E_PLUGIN_SETTINGS');
    expect(validateSettingsSchema([
      { key: 'a', label: 'a', type: 'select', default: '1', options: [{ value: '1', label: '一' }] },
    ])[0]?.code).toBe('E_PLUGIN_SETTINGS');
    expect(validateSettingsSchema([
      { key: 'a', label: 'a', type: 'text', default: '123456', maxLength: 3 },
    ])[0]?.code).toBe('E_PLUGIN_SETTINGS');
  });
});

describe('normalizeSettingValue', () => {
  it('布尔只接受 true/false', () => {
    const field: PluginSettingField = { key: 'b', label: 'b', type: 'boolean', default: false };
    expect(normalizeSettingValue(field, true)).toBe(true);
    expect(normalizeSettingValue(field, 'true')).toBe(false);
  });

  it('数字夹紧并按 step 对齐', () => {
    expect(normalizeSettingValue(numberField, 999)).toBe(100);
    expect(normalizeSettingValue(numberField, -5)).toBe(0);
    expect(normalizeSettingValue(numberField, 52)).toBe(50);
    expect(normalizeSettingValue(numberField, '')).toBe(50);
    expect(normalizeSettingValue(numberField, 'abc')).toBe(50);
  });

  it('select 非法值回落默认值', () => {
    expect(normalizeSettingValue(selectField, '10')).toBe('10');
    expect(normalizeSettingValue(selectField, '999')).toBe('30');
  });

  it('text 截断，非字符串回落默认值', () => {
    const field: PluginSettingField = { key: 't', label: 't', type: 'text', default: 'x', maxLength: 3 };
    expect(normalizeSettingValue(field, 'abcdef')).toBe('abc');
    expect(normalizeSettingValue(field, 7)).toBe('x');
  });
});

describe('normalizeSettings / defaultsOf', () => {
  const schema = [numberField, selectField];

  it('缺失键用默认值，未知键忽略', () => {
    expect(normalizeSettings(schema, { interval: '10', extra: 'x' }))
      .toEqual({ threshold: 50, interval: '10' });
    expect(defaultsOf(schema)).toEqual({ threshold: 50, interval: '30' });
  });

  it('损坏输入整体回落默认值', () => {
    expect(normalizeSettings(schema, null)).toEqual({ threshold: 50, interval: '30' });
    expect(normalizeSettings(schema, 'bad')).toEqual({ threshold: 50, interval: '30' });
  });
});
