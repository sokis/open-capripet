import { validateSettingsSchema, type PluginSettingsSchema } from './settings.ts';
import { BUILTIN_ONLY_PERMISSIONS, KNOWN_PLUGIN_PERMISSIONS } from './capabilities.ts';
import { validateContributions, type PluginContributions } from './contributions.ts';
import { validatePanelContributions, type PluginPanelContribution } from './panel.ts';
export type { PluginCommandContribution, PluginBotToolContribution, PluginContributions } from './contributions.ts';
export * from './panel.ts';

export const PLUGIN_API_VERSION = 1;

export * from './capabilities.ts';

// 'host' 保留：manager 的宿主事件来源哨兵是 from:"host"，插件 id 不得与宿主混淆（W3 事件 ACL）。
export const RESERVED_PLUGIN_IDS = ['weather-visual', 'overlay-weather', 'sprite-core', 'host'];

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

export const PLUGIN_TIERS = ['core', 'default', 'opt-in', 'experimental'] as const;
export type PluginTier = (typeof PLUGIN_TIERS)[number];

/** 清单来源：只有 builtin 能声明内置专用权限（见 BUILTIN_ONLY_PERMISSIONS）；缺省按 thirdparty。 */
export type PluginManifestSource = 'builtin' | 'thirdparty';

export interface PluginManifest {
  /** 清单种类；缺省时按路径推断为 plugin。 */
  kind?: 'plugin';
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  main: string;
  capabilities: string[];
  permissions: string[];
  author?: string;
  description?: string;
  settings?: PluginSettingsSchema;
  panel?: PluginPanelContribution[];
  contributions?: PluginContributions;
  /**
   * 能力档位：core 不可停用，default 默认启用但可停，opt-in/experimental 默认不启用。
   * 内置插件缺省视为 core；第三方插件安装后仍默认关闭（本字段不影响安装态）。
   */
  tier?: PluginTier;
  /** 可选的能力默认状态覆盖（内置插件用）；缺省按 tier 推导。 */
  defaultEnabled?: boolean;
}

export interface ManifestIssue {
  code: string;
  field: string;
  message: string;
}

export type ManifestResult =
  | { ok: true; value: PluginManifest }
  | { ok: false; issues: ManifestIssue[] };

/** 只接受包内相对路径；拒绝绝对路径、反斜杠、`.` 与 `..` 段。 */
export function isSafeRelativePath(value: string): boolean {
  if (typeof value !== 'string' || !value) return false;
  if (value.includes('\\') || value.startsWith('/')) return false;
  const parts = value.split('/');
  return parts.every((p) => p !== '' && p !== '.' && p !== '..');
}

const stringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');


/** 与 pet-spec.inferKindFromPath 对齐的轻量路径推断（sdk 零依赖）。 */
function inferPluginKindFromPath(filePath: string): 'plugin' | null {
  const p = filePath.replace(/\\/g, '/');
  if (/\/plugin\.json$/i.test(p)) return 'plugin';
  return null;
}

function resolvePluginKind(
  input: Record<string, unknown>,
  issues: ManifestIssue[],
  filePath?: string,
): 'plugin' {
  const raw = input.kind;
  if (raw === undefined) {
    if (filePath) inferPluginKindFromPath(filePath); // 路径识别失败仍默认 plugin
    return 'plugin';
  }
  if (raw !== 'plugin') {
    issues.push({ code: 'E_PLUGIN_KIND', field: 'kind', message: 'kind 必须为 "plugin"（缺省时按路径推断）' });
  }
  return 'plugin';
}

export function validateManifest(
  input: unknown,
  opts?: { path?: string; source?: PluginManifestSource },
): ManifestResult {
  const issues: ManifestIssue[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, issues: [{ code: 'E_PLUGIN_JSON', field: '', message: '清单必须是对象' }] };
  }
  const o = input as Record<string, unknown>;
  const source: PluginManifestSource = opts?.source === 'builtin' ? 'builtin' : 'thirdparty';
  const kind = resolvePluginKind(o, issues, opts?.path);

  if (typeof o.id !== 'string' || !ID_PATTERN.test(o.id)) {
    issues.push({ code: 'E_PLUGIN_ID', field: 'id', message: 'id 必须是 2–32 位小写字母/数字/连字符' });
  } else if (RESERVED_PLUGIN_IDS.includes(o.id) || o.id.startsWith('builtin-')) {
    issues.push({ code: 'E_PLUGIN_RESERVED', field: 'id', message: `id 已被内置插件保留：${o.id}` });
  }

  if (typeof o.name !== 'string' || !o.name.trim() || o.name.trim().length > 64) {
    issues.push({ code: 'E_PLUGIN_NAME', field: 'name', message: 'name 必须是 1–64 字符' });
  }
  if (typeof o.version !== 'string' || !VERSION_PATTERN.test(o.version)) {
    issues.push({ code: 'E_PLUGIN_VERSION', field: 'version', message: 'version 必须是 x.y.z' });
  }
  if (o.apiVersion !== PLUGIN_API_VERSION) {
    issues.push({ code: 'E_PLUGIN_API', field: 'apiVersion', message: `apiVersion 必须为 ${PLUGIN_API_VERSION}` });
  }
  if (typeof o.main !== 'string' || !isSafeRelativePath(o.main) || !o.main.endsWith('.js')) {
    issues.push({ code: 'E_PLUGIN_PATH', field: 'main', message: 'main 必须是包内相对 .js 路径' });
  }

  const capabilities = o.capabilities;
  const permissions = o.permissions;
  if (!stringArray(capabilities)) {
    issues.push({ code: 'E_PLUGIN_CAPABILITY', field: 'capabilities', message: 'capabilities 必须是字符串数组' });
  }
  if (!stringArray(permissions)) {
    issues.push({ code: 'E_PLUGIN_PERMISSION', field: 'permissions', message: 'permissions 必须是字符串数组' });
  }
  if (stringArray(permissions)) {
    const unknown = permissions.filter((p) => !(KNOWN_PLUGIN_PERMISSIONS as readonly string[]).includes(p));
    if (unknown.length) {
      issues.push({ code: 'E_PLUGIN_PERMISSION', field: 'permissions', message: `未知权限：${unknown.join(', ')}` });
    }
    // 内置专用权限前门：第三方清单（缺省来源）一律不得声明。
    if (source !== 'builtin') {
      const builtinOnly = [...new Set(permissions.filter((p) => (BUILTIN_ONLY_PERMISSIONS as readonly string[]).includes(p)))];
      if (builtinOnly.length) {
        issues.push({
          code: 'E_PLUGIN_PERMISSION',
          field: 'permissions',
          message: `权限仅内置插件可用：${builtinOnly.join(', ')}`,
        });
      }
    }
  }
  if (stringArray(capabilities) && stringArray(permissions)) {
    const missing = capabilities.filter((c) => !permissions.includes(c));
    if (missing.length) {
      issues.push({ code: 'E_PLUGIN_CAPABILITY', field: 'capabilities', message: `能力未在权限中声明：${missing.join(', ')}` });
    }
  }
  if (o.description !== undefined && (typeof o.description !== 'string' || o.description.length > 280)) {
    issues.push({ code: 'E_PLUGIN_JSON', field: 'description', message: 'description 必须是 ≤280 字符的字符串' });
  }
  if (o.author !== undefined && (typeof o.author !== 'string' || o.author.length > 64)) {
    issues.push({ code: 'E_PLUGIN_JSON', field: 'author', message: 'author 必须是 ≤64 字符的字符串' });
  }
  if (o.tier !== undefined && (typeof o.tier !== 'string' || !(PLUGIN_TIERS as readonly string[]).includes(o.tier))) {
    issues.push({ code: 'E_PLUGIN_TIER', field: 'tier', message: `tier 必须是 ${PLUGIN_TIERS.join('/')}` });
  }
  if (o.defaultEnabled !== undefined && typeof o.defaultEnabled !== 'boolean') {
    issues.push({ code: 'E_PLUGIN_TIER', field: 'defaultEnabled', message: 'defaultEnabled 必须是 true/false' });
  }

  const settingsIssues = validateSettingsSchema(o.settings);
  issues.push(...settingsIssues);
  if (
    Array.isArray(o.settings) &&
    o.settings.length > 0 &&
    stringArray(permissions) &&
    !permissions.includes('plugin.settings')
  ) {
    issues.push({
      code: 'E_PLUGIN_SETTINGS',
      field: 'permissions',
      message: '声明 settings 时必须包含 plugin.settings 权限',
    });
  }

  // 先 contributions 再 panel：list/form 的 command 必须引用已声明 command。
  const contributions = validateContributions(o.contributions, issues);
  const commandIds = new Set((contributions?.commands ?? []).map((c) => c.id));
  const panel = validatePanelContributions(o.panel, o.permissions, issues, commandIds);

  if (issues.length) return { ok: false, issues };
  return {
    ok: true,
    value: {
      kind,
      id: o.id as string,
      name: (o.name as string).trim(),
      version: o.version as string,
      apiVersion: o.apiVersion as number,
      main: o.main as string,
      capabilities: [...(o.capabilities as string[])],
      permissions: [...(o.permissions as string[])],
      ...(o.author !== undefined ? { author: o.author as string } : {}),
      ...(o.description !== undefined ? { description: o.description as string } : {}),
      ...(o.settings !== undefined ? { settings: o.settings as PluginSettingsSchema } : {}),
      ...(panel !== undefined ? { panel } : {}),
      ...(contributions !== undefined ? { contributions } : {}),
      ...(o.tier !== undefined ? { tier: o.tier as PluginTier } : {}),
      ...(o.defaultEnabled !== undefined ? { defaultEnabled: o.defaultEnabled as boolean } : {}),
    },
  };
}
