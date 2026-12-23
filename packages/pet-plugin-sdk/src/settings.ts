export const MAX_SETTINGS_FIELDS = 12;
export const MAX_SETTING_TEXT = 200;
const KEY_PATTERN = /^[a-z][A-Za-z0-9._-]{0,31}$/;

export type SettingType = 'boolean' | 'number' | 'select' | 'text';

export interface SettingOption {
  value: string;
  label: string;
}

export interface PluginSettingField {
  key: string;
  label: string;
  type: SettingType;
  default: boolean | number | string;
  help?: string;
  options?: SettingOption[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  maxLength?: number;
}

export type PluginSettingsSchema = PluginSettingField[];
export type SettingValue = boolean | number | string;
export type SettingValues = Record<string, SettingValue>;

export interface SettingsIssue {
  code: string;
  field: string;
  message: string;
}

const issue = (field: string, message: string): SettingsIssue => ({
  code: 'E_PLUGIN_SETTINGS',
  field,
  message,
});

export function validateSettingsSchema(input: unknown): SettingsIssue[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return [issue('settings', 'settings 必须是数组')];
  const issues: SettingsIssue[] = [];
  if (input.length > MAX_SETTINGS_FIELDS) {
    issues.push(issue('settings', `最多 ${MAX_SETTINGS_FIELDS} 项设置`));
  }
  const keys = new Set<string>();

  input.forEach((raw, i) => {
    const at = `settings[${i}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push(issue(at, '设置项必须是对象'));
      return;
    }
    const f = raw as Record<string, unknown>;

    if (typeof f.key !== 'string' || !KEY_PATTERN.test(f.key)) {
      issues.push(issue(`${at}.key`, 'key 必须是 1–32 位字母/数字/点/下划线/连字符，且首字符为小写字母'));
    } else if (keys.has(f.key)) {
      issues.push(issue(`${at}.key`, `key 重复：${f.key}`));
    } else {
      keys.add(f.key);
    }

    if (typeof f.label !== 'string' || !f.label.trim() || f.label.length > 24) {
      issues.push(issue(`${at}.label`, 'label 必须是 1–24 字符'));
    }
    if (f.help !== undefined && (typeof f.help !== 'string' || f.help.length > 80)) {
      issues.push(issue(`${at}.help`, 'help 必须 ≤80 字符'));
    }

    if (f.type !== 'boolean' && f.type !== 'number' && f.type !== 'select' && f.type !== 'text') {
      issues.push(issue(`${at}.type`, 'type 必须是 boolean/number/select/text'));
      return;
    }

    if (f.type === 'boolean') {
      if (typeof f.default !== 'boolean') {
        issues.push(issue(`${at}.default`, 'boolean 默认值必须是 true/false'));
      }
      return;
    }

    if (f.type === 'number') {
      if (typeof f.default !== 'number' || !Number.isFinite(f.default)) {
        issues.push(issue(`${at}.default`, 'number 默认值必须是有限数'));
      }
      for (const name of ['min', 'max', 'step'] as const) {
        if (f[name] !== undefined && (typeof f[name] !== 'number' || !Number.isFinite(f[name]))) {
          issues.push(issue(`${at}.${name}`, `${name} 必须是有限数`));
        }
      }
      if (typeof f.min === 'number' && typeof f.max === 'number' && f.min > f.max) {
        issues.push(issue(`${at}.min`, 'min 不能大于 max'));
      }
      if (typeof f.step === 'number' && f.step <= 0) {
        issues.push(issue(`${at}.step`, 'step 必须大于 0'));
      }
      if (typeof f.default === 'number' && Number.isFinite(f.default)) {
        if (typeof f.min === 'number' && f.default < f.min) {
          issues.push(issue(`${at}.default`, '默认值小于 min'));
        }
        if (typeof f.max === 'number' && f.default > f.max) {
          issues.push(issue(`${at}.default`, '默认值大于 max'));
        }
      }
      if (f.unit !== undefined && (typeof f.unit !== 'string' || f.unit.length > 8)) {
        issues.push(issue(`${at}.unit`, 'unit 必须 ≤8 字符'));
      }
      return;
    }

    if (f.type === 'select') {
      if (typeof f.default !== 'string') {
        issues.push(issue(`${at}.default`, 'select 默认值必须是字符串'));
      }
      if (!Array.isArray(f.options) || f.options.length < 2 || f.options.length > 12) {
        issues.push(issue(`${at}.options`, 'select 必须有 2–12 个选项'));
        return;
      }
      const values = new Set<string>();
      f.options.forEach((opt, j) => {
        const oat = `${at}.options[${j}]`;
        if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
          issues.push(issue(oat, '选项必须是对象'));
          return;
        }
        const o = opt as Record<string, unknown>;
        if (typeof o.value !== 'string' || !o.value || o.value.length > 40) {
          issues.push(issue(`${oat}.value`, 'value 必须是 1–40 字符字符串'));
        } else if (values.has(o.value)) {
          issues.push(issue(`${oat}.value`, `value 重复：${o.value}`));
        } else {
          values.add(o.value);
        }
        if (typeof o.label !== 'string' || !o.label.trim() || o.label.length > 24) {
          issues.push(issue(`${oat}.label`, 'label 必须是 1–24 字符'));
        }
      });
      if (typeof f.default === 'string' && !values.has(f.default)) {
        issues.push(issue(`${at}.default`, '默认值不在 options 中'));
      }
      return;
    }

    // text
    if (typeof f.default !== 'string') {
      issues.push(issue(`${at}.default`, 'text 默认值必须是字符串'));
    }
    const maxLength = f.maxLength === undefined ? 100 : f.maxLength;
    if (typeof maxLength !== 'number' || !Number.isInteger(maxLength) || maxLength < 1 || maxLength > MAX_SETTING_TEXT) {
      issues.push(issue(`${at}.maxLength`, `maxLength 必须是 1–${MAX_SETTING_TEXT} 的整数`));
    } else if (typeof f.default === 'string' && f.default.length > maxLength) {
      issues.push(issue(`${at}.default`, '默认值超过 maxLength'));
    }
  });

  return issues;
}

export function normalizeSettingValue(field: PluginSettingField, raw: unknown): SettingValue {
  if (field.type === 'boolean') {
    return raw === true || raw === false ? raw : (field.default as boolean);
  }

  if (field.type === 'number') {
    const n = typeof raw === 'number'
      ? raw
      : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);
    if (!Number.isFinite(n)) return field.default as number;
    let v = n;
    if (typeof field.min === 'number') v = Math.max(field.min, v);
    if (typeof field.max === 'number') v = Math.min(field.max, v);
    if (typeof field.step === 'number' && field.step > 0) {
      const base = typeof field.min === 'number' ? field.min : 0;
      v = base + Math.round((v - base) / field.step) * field.step;
      v = Math.round(v * 1e6) / 1e6;
      if (typeof field.min === 'number') v = Math.max(field.min, v);
      if (typeof field.max === 'number') v = Math.min(field.max, v);
    }
    return v;
  }

  if (field.type === 'select') {
    return typeof raw === 'string' && (field.options || []).some((o) => o.value === raw)
      ? raw
      : (field.default as string);
  }

  if (typeof raw !== 'string') return field.default as string;
  const max = typeof field.maxLength === 'number' ? field.maxLength : 100;
  return raw.length > max ? raw.slice(0, max) : raw;
}

export function normalizeSettings(schema: PluginSettingsSchema, raw: unknown): SettingValues {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const out: SettingValues = {};
  for (const field of schema) {
    out[field.key] = normalizeSettingValue(field, Object.hasOwn(src, field.key) ? src[field.key] : undefined);
  }
  return out;
}

export function defaultsOf(schema: PluginSettingsSchema): SettingValues {
  return normalizeSettings(schema, {});
}
