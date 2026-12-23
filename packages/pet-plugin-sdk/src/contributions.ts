import type { ManifestIssue } from './manifest.ts';

const CONTRIBUTION_ID = /^[a-z][A-Za-z0-9_-]{0,47}$/;
const MAX_CONTRIBUTIONS = 8;
const MAX_SCHEMA_PROPERTIES = 16;
const MAX_SCHEMA_DEPTH = 5;
const SAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export interface PluginCommandContribution {
  id: string;
  label: string;
}

export interface PluginBotToolContribution {
  id: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  command: string;
  risk?: 'low' | 'medium' | 'high';
  policy?: 'allow' | 'ask';
}

export interface PluginContributions {
  commands?: PluginCommandContribution[];
  botTools?: PluginBotToolContribution[];
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max;
}

function issue(issues: ManifestIssue[], field: string, message: string): void {
  issues.push({ code: 'E_PLUGIN_CONTRIBUTION', field, message });
}

function checkFields(raw: Record<string, unknown>, allowed: Set<string>, at: string, issues: ManifestIssue[]): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) issue(issues, `${at}.${key}`, `未知字段：${key}`);
    if (SAFE_KEYS.has(key)) issue(issues, `${at}.${key}`, `危险字段名：${key}`);
  }
}

function validateSchema(raw: unknown, at: string, issues: ManifestIssue[], depth = 0): Record<string, unknown> {
  if (!object(raw)) {
    issue(issues, at, 'schema 必须是对象');
    return {};
  }
  checkFields(raw, new Set(['type', 'description', 'properties', 'required', 'items', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength']), at, issues);
  if (depth > MAX_SCHEMA_DEPTH) issue(issues, at, 'schema 嵌套过深');
  if (raw.type !== undefined && (typeof raw.type !== 'string' || !['object', 'string', 'number', 'integer', 'boolean', 'array'].includes(raw.type))) {
    issue(issues, `${at}.type`, '不支持的 schema type');
  }
  if (raw.description !== undefined && !text(raw.description, 240)) issue(issues, `${at}.description`, 'description 必须是 1–240 字符');
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength']) {
    if (raw[key] !== undefined && (typeof raw[key] !== 'number' || !Number.isFinite(raw[key]))) issue(issues, `${at}.${key}`, '必须是有限数字');
  }
  if (raw.enum !== undefined && (!Array.isArray(raw.enum) || raw.enum.length > 32 || raw.enum.some((v) => !['string', 'number', 'boolean'].includes(typeof v)))) {
    issue(issues, `${at}.enum`, 'enum 只能是最多 32 个字符串/数字/布尔值');
  }
  if (raw.required !== undefined) {
    if (!Array.isArray(raw.required) || raw.required.length > MAX_SCHEMA_PROPERTIES || raw.required.some((key) => typeof key !== 'string' || !key)) {
      issue(issues, `${at}.required`, 'required 必须是非空字段名数组');
    } else if (!object(raw.properties)) {
      if (raw.required.length) issue(issues, `${at}.required`, 'required 需要同时声明 properties');
    } else {
      for (const key of raw.required) if (!Object.hasOwn(raw.properties, key)) issue(issues, `${at}.required`, `required 引用了未声明字段：${key}`);
    }
  }
  if (raw.properties !== undefined) {
    if (!object(raw.properties)) issue(issues, `${at}.properties`, 'properties 必须是对象');
    else {
      const entries = Object.entries(raw.properties);
      if (entries.length > MAX_SCHEMA_PROPERTIES) issue(issues, `${at}.properties`, `字段数不能超过 ${MAX_SCHEMA_PROPERTIES}`);
      for (const [key, value] of entries) {
        if (!key || SAFE_KEYS.has(key) || key.length > 48) issue(issues, `${at}.properties.${key}`, '字段名非法');
        validateSchema(value, `${at}.properties.${key}`, issues, depth + 1);
      }
    }
  }
  if (raw.items !== undefined) validateSchema(raw.items, `${at}.items`, issues, depth + 1);
  return JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
}

export function validateContributions(input: unknown, issues: ManifestIssue[]): PluginContributions | undefined {
  if (input === undefined) return undefined;
  if (!object(input)) {
    issue(issues, 'contributions', 'contributions 必须是对象');
    return undefined;
  }
  checkFields(input, new Set(['commands', 'botTools']), 'contributions', issues);
  const out: PluginContributions = {};
  const commandIds = new Set<string>();
  if (input.commands !== undefined) {
    if (!Array.isArray(input.commands)) issue(issues, 'contributions.commands', 'commands 必须是数组');
    const commands: PluginCommandContribution[] = [];
    for (const [index, value] of (Array.isArray(input.commands) ? input.commands : []).entries()) {
      const at = `contributions.commands[${index}]`;
      if (!object(value)) { issue(issues, at, '命令必须是对象'); continue; }
      checkFields(value, new Set(['id', 'label']), at, issues);
      if (typeof value.id !== 'string' || !CONTRIBUTION_ID.test(value.id)) issue(issues, `${at}.id`, '命令 id 非法');
      else if (commandIds.has(value.id)) issue(issues, `${at}.id`, '命令 id 重复');
      else commandIds.add(value.id);
      if (!text(value.label, 40)) issue(issues, `${at}.label`, 'label 必须是 1–40 字符');
      if (typeof value.id === 'string' && text(value.label, 40)) commands.push({ id: value.id, label: value.label.trim() });
    }
    if (commands.length > MAX_CONTRIBUTIONS) issue(issues, 'contributions.commands', `命令最多 ${MAX_CONTRIBUTIONS} 个`);
    out.commands = commands;
  }
  if (input.botTools !== undefined) {
    if (!Array.isArray(input.botTools)) issue(issues, 'contributions.botTools', 'botTools 必须是数组');
    const tools: PluginBotToolContribution[] = [];
    const toolIds = new Set<string>();
    for (const [index, value] of (Array.isArray(input.botTools) ? input.botTools : []).entries()) {
      const at = `contributions.botTools[${index}]`;
      if (!object(value)) { issue(issues, at, '工具必须是对象'); continue; }
      checkFields(value, new Set(['id', 'label', 'description', 'parameters', 'command', 'risk', 'policy']), at, issues);
      if (typeof value.id !== 'string' || !CONTRIBUTION_ID.test(value.id)) issue(issues, `${at}.id`, '工具 id 非法');
      else if (toolIds.has(value.id)) issue(issues, `${at}.id`, '工具 id 重复');
      else toolIds.add(value.id);
      if (!text(value.label, 40)) issue(issues, `${at}.label`, 'label 必须是 1–40 字符');
      if (!text(value.description, 400)) issue(issues, `${at}.description`, 'description 必须是 1–400 字符');
      if (typeof value.command !== 'string' || !commandIds.has(value.command)) issue(issues, `${at}.command`, '必须引用已声明 command');
      if (value.risk !== undefined && !['low', 'medium', 'high'].includes(String(value.risk))) issue(issues, `${at}.risk`, 'risk 非法');
      if (value.policy !== undefined && !['allow', 'ask'].includes(String(value.policy))) issue(issues, `${at}.policy`, 'policy 非法');
      const parameters = validateSchema(value.parameters, `${at}.parameters`, issues);
      if (!object(value.parameters) || value.parameters.type !== 'object') {
        issue(issues, `${at}.parameters`, 'parameters 顶层必须是 type:"object" 的 JSON Schema');
      }
      if (typeof value.id === 'string' && text(value.label, 40) && text(value.description, 400) && typeof value.command === 'string') {
        tools.push({
          id: value.id, label: value.label.trim(), description: value.description.trim(), parameters, command: value.command,
          ...(value.risk !== undefined ? { risk: value.risk as 'low' | 'medium' | 'high' } : {}),
          ...(value.policy !== undefined ? { policy: value.policy as 'allow' | 'ask' } : {}),
        });
      }
    }
    if (tools.length > MAX_CONTRIBUTIONS) issue(issues, 'contributions.botTools', `Bot 工具最多 ${MAX_CONTRIBUTIONS} 个`);
    out.botTools = tools;
  }
  return out;
}
