// panel.ts — 助理面板页面贡献（chat / info / list / form）的类型与静态校验。
// 宿主只按 kind 渲染有限组件，插件不写 HTML/CSS；这里负责把「作者写了什么」挡在清单阶段。
import type { ManifestIssue } from './manifest.ts';

export const PANEL_KINDS = ['chat', 'info', 'list', 'form'] as const;
export type PluginPanelKind = (typeof PANEL_KINDS)[number];

export const PANEL_ZONES = ['main', 'pet', 'settings'] as const;
export type PluginPanelZone = (typeof PANEL_ZONES)[number];

export const PANEL_FIELD_TYPES = ['text', 'number', 'select', 'boolean'] as const;
export type PluginPanelFieldType = (typeof PANEL_FIELD_TYPES)[number];

export const MAX_PANEL_PAGES = 4;
export const MAX_PANEL_FIELDS = 8;
export const DEFAULT_PANEL_SUBMIT_LABEL = '提交';

export interface PluginPanelSelectOption {
  value: string;
  label: string;
}

/**
 * form 的一个输入字段。`default` 的类型随 `type` 而定：
 * text → string；number → number；select → string；boolean → boolean。
 * 只有对应 type 的字段会被接受（见 FIELD_TYPE_KEYS）。
 */
export interface PluginPanelField {
  key: string;
  label: string;
  type: PluginPanelFieldType;
  required?: boolean;
  default?: string | number | boolean;
  placeholder?: string;
  help?: string;
  /** text 专用：1–200 整数，缺省 80。 */
  maxLength?: number;
  /** number 专用。 */
  min?: number;
  max?: number;
  step?: number;
  /** select 专用：2–12 项，value 唯一。 */
  options?: PluginPanelSelectOption[];
}

/**
 * 插件在助理面板上声明的页面。宿主只渲染有限的内置组件（见 kind），
 * 插件不写 HTML/CSS；main 区只对内置 chat 开放，第三方只能加到宠物/设置二级页。
 *
 * - info / chat：只有公共字段；
 * - list：公共字段 + 必填 `command`（引用 `contributions.commands[].id`）；
 * - form：公共字段 + 必填 `command` + 必填 `fields`（1–8 项）+ 可选 `submitLabel`。
 */
export interface PluginPanelContribution {
  id: string;
  label: string;
  kind: PluginPanelKind;
  zone: PluginPanelZone;
  order?: number;
  command?: string;
  fields?: PluginPanelField[];
  submitLabel?: string;
}

const PANEL_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const FIELD_KEY_PATTERN = /^[a-z][A-Za-z0-9._-]{0,31}$/;

const MAX_PANEL_LABEL = 16;
const MAX_FIELD_LABEL = 24;
const MAX_HELP = 80;
const MAX_PLACEHOLDER = 60;
const DEFAULT_TEXT_MAX_LENGTH = 80;
const MAX_TEXT_LENGTH = 200;
const MAX_OPTION_VALUE = 40;
const MIN_SELECT_OPTIONS = 2;
const MAX_SELECT_OPTIONS = 12;

const BASE_PANEL_KEYS = ['id', 'label', 'kind', 'zone', 'order'] as const;
const FIELD_BASE_KEYS = ['key', 'label', 'type', 'required', 'placeholder', 'help'] as const;
const FIELD_TYPE_KEYS: Record<PluginPanelFieldType, readonly string[]> = {
  text: ['default', 'maxLength'],
  number: ['default', 'min', 'max', 'step'],
  select: ['default', 'options'],
  boolean: ['default'],
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function issue(issues: ManifestIssue[], field: string, message: string): void {
  issues.push({ code: 'E_PLUGIN_PANEL', field, message });
}

function checkKeys(
  raw: Record<string, unknown>,
  allowed: readonly string[],
  at: string,
  issues: ManifestIssue[],
  message: (key: string) => string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(raw)) {
    if (!allowedSet.has(key)) issue(issues, `${at}.${key}`, message(key));
  }
}

interface ParsedOptions {
  options: PluginPanelSelectOption[];
  values: Set<string>;
}

function validateFieldOptions(raw: unknown, at: string, issues: ManifestIssue[]): ParsedOptions | undefined {
  if (!Array.isArray(raw)) {
    issue(issues, `${at}.options`, `select 字段必须声明 options（${MIN_SELECT_OPTIONS}–${MAX_SELECT_OPTIONS} 项）`);
    return undefined;
  }
  if (raw.length < MIN_SELECT_OPTIONS || raw.length > MAX_SELECT_OPTIONS) {
    issue(issues, `${at}.options`, `select 字段必须有 ${MIN_SELECT_OPTIONS}–${MAX_SELECT_OPTIONS} 个选项`);
  }
  const options: PluginPanelSelectOption[] = [];
  const values = new Set<string>();
  raw.forEach((entry, j) => {
    const oat = `${at}.options[${j}]`;
    if (!isObject(entry)) {
      issue(issues, oat, '选项必须是对象');
      return;
    }
    checkKeys(entry, ['value', 'label'], oat, issues, (key) => `选项不支持字段：${key}`);
    let ok = true;
    if (typeof entry.value !== 'string' || entry.value.length < 1 || entry.value.length > MAX_OPTION_VALUE) {
      issue(issues, `${oat}.value`, `value 必须是 1–${MAX_OPTION_VALUE} 字符字符串`);
      ok = false;
    } else if (values.has(entry.value)) {
      issue(issues, `${oat}.value`, `value 重复：${entry.value}`);
      ok = false;
    } else {
      values.add(entry.value);
    }
    if (typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > MAX_FIELD_LABEL) {
      issue(issues, `${oat}.label`, `label 必须是 1–${MAX_FIELD_LABEL} 字符`);
      ok = false;
    }
    if (ok) options.push({ value: entry.value as string, label: (entry.label as string).trim() });
  });
  return { options, values };
}

function validatePanelField(
  raw: unknown,
  at: string,
  issues: ManifestIssue[],
  keys: Set<string>,
): PluginPanelField | undefined {
  const before = issues.length;
  if (!isObject(raw)) {
    issue(issues, at, '字段声明必须是对象');
    return undefined;
  }

  if (typeof raw.key !== 'string' || !FIELD_KEY_PATTERN.test(raw.key)) {
    issue(issues, `${at}.key`, 'key 必须是 1–32 位字母/数字/点/下划线/连字符，且首字符为小写字母');
  } else if (keys.has(raw.key)) {
    issue(issues, `${at}.key`, `key 重复：${raw.key}`);
  } else {
    keys.add(raw.key);
  }

  if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.length > MAX_FIELD_LABEL) {
    issue(issues, `${at}.label`, `label 必须是 1–${MAX_FIELD_LABEL} 字符`);
  }
  if (raw.help !== undefined && (typeof raw.help !== 'string' || raw.help.length > MAX_HELP)) {
    issue(issues, `${at}.help`, `help 必须 ≤${MAX_HELP} 字符`);
  }
  if (raw.placeholder !== undefined && (typeof raw.placeholder !== 'string' || raw.placeholder.length > MAX_PLACEHOLDER)) {
    issue(issues, `${at}.placeholder`, `placeholder 必须 ≤${MAX_PLACEHOLDER} 字符`);
  }
  if (raw.required !== undefined && typeof raw.required !== 'boolean') {
    issue(issues, `${at}.required`, 'required 必须是 true/false');
  }

  const type = raw.type;
  if (typeof type !== 'string' || !(PANEL_FIELD_TYPES as readonly string[]).includes(type)) {
    issue(issues, `${at}.type`, `type 必须是 ${PANEL_FIELD_TYPES.join('/')}`);
    checkKeys(raw, FIELD_BASE_KEYS, at, issues, (key) => `未知字段：${key}`);
    return undefined;
  }
  const fieldType = type as PluginPanelFieldType;
  checkKeys(raw, [...FIELD_BASE_KEYS, ...FIELD_TYPE_KEYS[fieldType]], at, issues, (key) =>
    (FIELD_BASE_KEYS as readonly string[]).includes(key) ? `未知字段：${key}` : `${fieldType} 字段不支持：${key}`);

  let parsedOptions: ParsedOptions | undefined;
  if (fieldType === 'text') {
    if (raw.default !== undefined && typeof raw.default !== 'string') {
      issue(issues, `${at}.default`, 'text 字段的 default 必须是字符串');
    }
    const maxLength = raw.maxLength === undefined ? DEFAULT_TEXT_MAX_LENGTH : raw.maxLength;
    let maxLengthOk = true;
    if (
      raw.maxLength !== undefined &&
      (typeof raw.maxLength !== 'number' || !Number.isInteger(raw.maxLength) || raw.maxLength < 1 || raw.maxLength > MAX_TEXT_LENGTH)
    ) {
      issue(issues, `${at}.maxLength`, `maxLength 必须是 1–${MAX_TEXT_LENGTH} 的整数`);
      maxLengthOk = false;
    }
    if (maxLengthOk && typeof raw.default === 'string' && raw.default.length > (maxLength as number)) {
      issue(issues, `${at}.default`, `默认值超过 maxLength（${maxLength as number}）`);
    }
  } else if (fieldType === 'number') {
    if (raw.default !== undefined && !isFiniteNumber(raw.default)) {
      issue(issues, `${at}.default`, 'number 字段的 default 必须是有限数');
    }
    for (const name of ['min', 'max', 'step'] as const) {
      if (raw[name] !== undefined && !isFiniteNumber(raw[name])) {
        issue(issues, `${at}.${name}`, `${name} 必须是有限数`);
      }
    }
    const min = isFiniteNumber(raw.min) ? raw.min : undefined;
    const max = isFiniteNumber(raw.max) ? raw.max : undefined;
    const step = isFiniteNumber(raw.step) ? raw.step : undefined;
    if (min !== undefined && max !== undefined && min > max) {
      issue(issues, `${at}.min`, 'min 不能大于 max');
    }
    if (step !== undefined && step <= 0) {
      issue(issues, `${at}.step`, 'step 必须大于 0');
    }
    if (isFiniteNumber(raw.default)) {
      if (min !== undefined && raw.default < min) issue(issues, `${at}.default`, '默认值小于 min');
      if (max !== undefined && raw.default > max) issue(issues, `${at}.default`, '默认值大于 max');
    }
  } else if (fieldType === 'select') {
    parsedOptions = validateFieldOptions(raw.options, at, issues);
    if (raw.default === undefined) {
      issue(issues, `${at}.default`, 'select 字段必须提供 default');
    } else if (typeof raw.default !== 'string') {
      issue(issues, `${at}.default`, 'select 字段的 default 必须是字符串');
    } else if (parsedOptions && !parsedOptions.values.has(raw.default)) {
      issue(issues, `${at}.default`, '默认值不在 options 中');
    }
  } else if (raw.default !== undefined && typeof raw.default !== 'boolean') {
    issue(issues, `${at}.default`, 'boolean 字段的 default 必须是 true/false');
  }

  if (issues.length > before) return undefined;

  const out: PluginPanelField = {
    key: raw.key as string,
    label: (raw.label as string).trim(),
    type: fieldType,
  };
  if (raw.required !== undefined) out.required = raw.required as boolean;
  if (raw.default !== undefined) out.default = raw.default as string | number | boolean;
  if (raw.placeholder !== undefined) out.placeholder = raw.placeholder as string;
  if (raw.help !== undefined) out.help = raw.help as string;
  if (fieldType === 'text' && raw.maxLength !== undefined) out.maxLength = raw.maxLength as number;
  if (fieldType === 'number') {
    if (raw.min !== undefined) out.min = raw.min as number;
    if (raw.max !== undefined) out.max = raw.max as number;
    if (raw.step !== undefined) out.step = raw.step as number;
  }
  if (fieldType === 'select') out.options = parsedOptions?.options ?? [];
  return out;
}

/**
 * 校验并归一化 `manifest.panel`。command 引用必须已在 `manifest.contributions.commands`
 * 中声明，调用方（manifest.ts）先跑 contributions 再把 commandIds 传进来。
 */
export function validatePanelContributions(
  input: unknown,
  permissions: unknown,
  issues: ManifestIssue[],
  commandIds: ReadonlySet<string> = new Set<string>(),
): PluginPanelContribution[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    issue(issues, 'panel', 'panel 必须是数组');
    return undefined;
  }
  if (input.length > MAX_PANEL_PAGES) {
    issue(issues, 'panel', `panel 最多 ${MAX_PANEL_PAGES} 个页面`);
  }

  const out: PluginPanelContribution[] = [];
  const ids = new Set<string>();
  const permissionList = Array.isArray(permissions) && permissions.every((p) => typeof p === 'string')
    ? (permissions as string[])
    : undefined;

  input.forEach((raw, i) => {
    const at = `panel[${i}]`;
    if (!isObject(raw)) {
      issue(issues, at, '页面声明必须是对象');
      return;
    }
    const before = issues.length;

    if (typeof raw.id !== 'string' || !PANEL_ID_PATTERN.test(raw.id)) {
      issue(issues, `${at}.id`, 'id 必须是小写字母开头的 2–32 位小写字母/数字/连字符');
    } else if (ids.has(raw.id)) {
      issue(issues, `${at}.id`, `页面 id 重复：${raw.id}`);
    } else {
      ids.add(raw.id);
    }
    if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.length > MAX_PANEL_LABEL) {
      issue(issues, `${at}.label`, `label 必须是 1–${MAX_PANEL_LABEL} 字符`);
    }
    const kindOk = typeof raw.kind === 'string' && (PANEL_KINDS as readonly string[]).includes(raw.kind);
    if (!kindOk) {
      issue(issues, `${at}.kind`, `kind 必须是 ${PANEL_KINDS.join('/')}`);
    }
    const zoneOk = typeof raw.zone === 'string' && (PANEL_ZONES as readonly string[]).includes(raw.zone);
    if (!zoneOk) {
      issue(issues, `${at}.zone`, `zone 必须是 ${PANEL_ZONES.join('/')}`);
    }
    if (
      raw.order !== undefined &&
      (typeof raw.order !== 'number' || !Number.isInteger(raw.order) || raw.order < 0 || raw.order > 999)
    ) {
      issue(issues, `${at}.order`, 'order 必须是 0–999 的整数');
    }

    const kind = kindOk ? (raw.kind as PluginPanelKind) : undefined;
    const zone = zoneOk ? (raw.zone as PluginPanelZone) : undefined;

    // 严格字段：只允许该 kind 的公共字段 + 专属字段；info/chat 带 command/fields/submitLabel 也报错。
    const extraKeys = kind === 'list' ? ['command'] : kind === 'form' ? ['command', 'fields', 'submitLabel'] : [];
    checkKeys(raw, [...BASE_PANEL_KEYS, ...extraKeys], at, issues, (key) => `该页面类型不支持字段：${key}`);

    if (kind && zone) {
      if (kind === 'chat' && zone !== 'main') {
        issue(issues, `${at}.zone`, 'chat 页面只能放在 main 区');
      } else if (kind !== 'chat' && zone === 'main') {
        issue(issues, `${at}.zone`, '只有 chat 页面可以放在 main 区；info/list/form 只能用 pet 或 settings 区');
      }
    }

    if (kind === 'chat' && permissionList) {
      const missing = ['ai.chat', 'ui.push'].filter((p) => !permissionList.includes(p));
      if (missing.length) {
        issue(issues, `${at}.kind`, `chat 页面需要权限：${missing.join(', ')}`);
      }
    }

    let command: string | undefined;
    let fields: PluginPanelField[] | undefined;
    let submitLabel: string | undefined;

    if (kind === 'list' || kind === 'form') {
      if (raw.command === undefined) {
        issue(issues, `${at}.command`, `${kind} 页面必须声明 command`);
      } else if (typeof raw.command !== 'string' || !raw.command) {
        issue(issues, `${at}.command`, 'command 必须是非空字符串');
      } else if (!commandIds.has(raw.command)) {
        issue(issues, `${at}.command`, `command 未在 contributions.commands 中声明：${raw.command}`);
      } else {
        command = raw.command;
      }
    }

    if (kind === 'form') {
      if (raw.fields === undefined) {
        issue(issues, `${at}.fields`, `form 页面必须声明 fields（1–${MAX_PANEL_FIELDS} 项）`);
      } else if (!Array.isArray(raw.fields)) {
        issue(issues, `${at}.fields`, 'fields 必须是数组');
      } else {
        if (raw.fields.length < 1 || raw.fields.length > MAX_PANEL_FIELDS) {
          issue(issues, `${at}.fields`, `form 页面必须有 1–${MAX_PANEL_FIELDS} 个字段`);
        }
        const keys = new Set<string>();
        const parsed: PluginPanelField[] = [];
        raw.fields.forEach((entry, j) => {
          const field = validatePanelField(entry, `${at}.fields[${j}]`, issues, keys);
          if (field) parsed.push(field);
        });
        fields = parsed;
      }
      if (raw.submitLabel !== undefined) {
        if (typeof raw.submitLabel !== 'string' || !raw.submitLabel.trim() || raw.submitLabel.length > MAX_PANEL_LABEL) {
          issue(issues, `${at}.submitLabel`, `submitLabel 必须是 1–${MAX_PANEL_LABEL} 字符`);
        } else {
          submitLabel = raw.submitLabel.trim();
        }
      }
    }

    if (issues.length > before) return;

    out.push({
      id: raw.id as string,
      label: (raw.label as string).trim(),
      kind: kind as PluginPanelKind,
      zone: zone as PluginPanelZone,
      ...(raw.order !== undefined ? { order: raw.order as number } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(fields !== undefined ? { fields } : {}),
      ...(kind === 'form' ? { submitLabel: submitLabel ?? DEFAULT_PANEL_SUBMIT_LABEL } : {}),
    });
  });

  return out;
}
