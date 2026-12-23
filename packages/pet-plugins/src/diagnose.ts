import type { InspectedPackage } from './inspect.ts';

/** 作者文档路径（相对仓库根）；plugin:check 的失败提示固定指向它。 */
export const PLUGIN_CHECK_DOC = 'docs/plugins/authoring.md';

/** 静态校验摘要用到的最小清单形状（纯函数，不依赖 SDK 运行时）。 */
export interface CheckSummaryInput {
  panel?: ReadonlyArray<{ id: string; kind: string; zone: string }>;
  settings?: ReadonlyArray<unknown>;
  contributions?: {
    commands?: ReadonlyArray<unknown>;
    botTools?: ReadonlyArray<unknown>;
  };
}

export interface PluginPanelSummary {
  /** 页面总数（0–4）。 */
  count: number;
  /** 各 kind 的页数，只列出现过的 kind（固定顺序 chat/info/list/form）。 */
  kinds: Record<string, number>;
  /** 每页的 id/kind/zone，供 --json 消费方定位。 */
  pages: Array<{ id: string; kind: string; zone: string }>;
}

export interface PluginContributionsSummary {
  /** contributions.commands 数量。 */
  commands: number;
  /** contributions.botTools 数量。 */
  botTools: number;
}

export interface PluginCheckSummary {
  panel: PluginPanelSummary;
  /** settings 项数。 */
  settings: number;
  contributions: PluginContributionsSummary;
  /** 单行中文摘要（不含前缀“摘要：”）。 */
  text: string;
}

const PANEL_KIND_ORDER = ['chat', 'info', 'list', 'form'] as const;

function orderedKinds(counts: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const kind of PANEL_KIND_ORDER) {
    if (counts[kind]) out[kind] = counts[kind];
  }
  for (const kind of Object.keys(counts)) {
    if (!(kind in out) && counts[kind]) out[kind] = counts[kind];
  }
  return out;
}

/** 从清单算出 PASS 摘要：panel 页数/类型、settings 项数、commands/botTools 数。 */
export function summarizePlugin(manifest: CheckSummaryInput): PluginCheckSummary {
  const panel = Array.isArray(manifest.panel) ? manifest.panel : [];
  const counts: Record<string, number> = {};
  const pages: PluginPanelSummary['pages'] = [];
  for (const page of panel) {
    if (!page || typeof page !== 'object') continue;
    const kind = typeof page.kind === 'string' ? page.kind : 'unknown';
    counts[kind] = (counts[kind] || 0) + 1;
    pages.push({ id: String(page.id ?? ''), kind, zone: String(page.zone ?? '') });
  }
  const kinds = orderedKinds(counts);
  const settings = Array.isArray(manifest.settings) ? manifest.settings.length : 0;
  const contributions = manifest.contributions ?? {};
  const commands = Array.isArray(contributions.commands) ? contributions.commands.length : 0;
  const botTools = Array.isArray(contributions.botTools) ? contributions.botTools.length : 0;

  const kindText = Object.entries(kinds)
    .map(([kind, n]) => `${kind}×${n}`)
    .join('、');
  const panelText = panel.length ? `panel ${panel.length} 页（${kindText}）` : 'panel 0 页（无）';
  const text = `${panelText} · settings ${settings} 项 · commands ${commands} 个 · botTools ${botTools} 个`;

  return {
    panel: { count: panel.length, kinds, pages },
    settings,
    contributions: { commands, botTools },
    text,
  };
}

/** 错误码 → 面向插件作者的中文提示（贴合本仓库的权限/面板/贡献规则）。 */
export function hintForErrorCode(code: string): string {
  switch (code) {
    case 'E_PLUGIN_PERMISSION':
      return '检查 permissions 里的权限名是否拼写正确（只认 docs/plugins/authoring.md 权限表里的名字）；telemetry.sink、pet.control、pet.say、ai.chat、ui.push、voice 是内置专用权限，第三方插件不能声明。';
    case 'E_PLUGIN_CAPABILITY':
      return '检查 capabilities：每一项都必须同时出现在 permissions 里；不调用宿主能力的插件可以写 capabilities: [] 或与 permissions 保持一致。';
    case 'E_PLUGIN_PANEL':
      return '检查 panel：kind 只能是 chat/info/list/form，zone 只能是 pet/settings（chat 仅限内置插件且只在 main）；list/form 的 command 必须引用 contributions.commands 里已声明的 id；form 还必须带 1–8 个合法 fields（key 首字符小写、可含大写字母/数字/._-，同页唯一），list 不能带 fields/submitLabel，字段类型与默认值要匹配。';
    case 'E_PLUGIN_CONTRIBUTION':
      return '检查 contributions：commands 的 id/label 格式与重复；botTools[].command 必须引用已声明的 command id；parameters 的 schema 必须是顶层 type:"object" 的受限 JSON Schema（字段数、嵌套、enum 有上限）。';
    case 'E_PLUGIN_SETTINGS':
      return '检查 settings 字段：key 唯一、首字符小写且匹配 ^[a-z][A-Za-z0-9._-]{0,31}$（允许 camelCase），label 1–24 字符，type 为 boolean/number/select/text 且默认值/选项匹配；声明 settings 时 permissions 必须包含 plugin.settings。';
    case 'E_PLUGIN_JSON':
      return '检查插件目录下的 plugin.json 是否存在、是否为合法 JSON 对象；description ≤280 字符、author ≤64 字符。';
    case 'E_PLUGIN_ID':
      return '检查 id：必须匹配 ^[a-z0-9][a-z0-9-]{1,31}$（2–32 位小写字母/数字/连字符），且不能以 builtin- 开头。';
    case 'E_PLUGIN_RESERVED':
      return '换一个 id：内置保留 id（weather-visual、overlay-weather、sprite-core、host）与 builtin- 前缀不能用于第三方插件。';
    case 'E_PLUGIN_NAME':
      return '检查 name：必须是 1–64 字符的展示名。';
    case 'E_PLUGIN_VERSION':
      return '检查 version：必须写成 x.y.z（例如 0.1.0）。';
    case 'E_PLUGIN_API':
      return '检查 apiVersion：当前必须为 1。';
    case 'E_PLUGIN_KIND':
      return '检查 kind：只能是 "plugin"（或不写，缺省按 plugin 处理）。';
    case 'E_PLUGIN_PATH':
      return '检查 main 与目录：main 必须是包内相对 .js 路径；插件目录不允许符号链接、可执行文件或未知扩展名（只允许 .json/.js/.md/.txt/.png），main 不能越出目录。';
    case 'E_PLUGIN_MAIN':
      return '清单 main 指向的主文件不存在：确认 main.js 在插件目录内，且文件名与 main 字段一致。';
    case 'E_PLUGIN_TIER':
      return '检查 tier/defaultEnabled：tier 只能是 core/default/opt-in/experimental，defaultEnabled 必须是 true/false；第三方插件安装后仍默认停用。';
    case 'E_PLUGIN_SIZE':
      return '插件包过大：单文件 ≤2MB、主文件 ≤256KB、文件数 ≤200；删掉不需要的大文件或拆小。';
    case 'E_PLUGIN_NOT_FOUND':
      return '找不到插件目录：确认路径存在、拼写正确，并把目录（不是 plugin.json）传给 pnpm plugin:check。';
    case 'E_PLUGIN_EXISTS':
      return '同 id 插件已安装：先卸载旧版本，或换一个 id 再装。';
    case 'E_PLUGIN_LIMIT':
      return '最多安装 32 个插件：先卸载不再使用的插件。';
    default:
      return '按插件作者指南逐项核对 plugin.json 与目录结构；改完再跑一次 pnpm plugin:check。';
  }
}

/** `--json` 成功结果：保留原有 ok/id/name/version/permissions/files/dir，并追加摘要字段。 */
export function buildPassResult(
  inspected: Pick<InspectedPackage, 'manifest' | 'files' | 'root'>,
): Record<string, unknown> {
  const m = inspected.manifest;
  const summary = summarizePlugin(m);
  return {
    ok: true,
    id: m.id,
    name: m.name,
    version: m.version,
    permissions: m.permissions,
    files: inspected.files,
    dir: inspected.root,
    panel: summary.panel,
    settings: summary.settings,
    contributions: summary.contributions,
    summary: summary.text,
  };
}

/** `--json` 失败结果：`{ok:false, code, message, hint}`。 */
export function buildFailResult(code: string, message: string): Record<string, unknown> {
  return { ok: false, code, message, hint: hintForErrorCode(code) };
}

/** 人类可读的成功输出（PASS 行 + 摘要行 + 文件列表）。 */
export function formatPassReport(
  inspected: Pick<InspectedPackage, 'manifest' | 'files'>,
): string[] {
  const m = inspected.manifest;
  const summary = summarizePlugin(m);
  return [
    `PASS ${m.id} v${m.version} permissions=${m.permissions.join(',')} files=${inspected.files.length}`,
    `摘要：${summary.text}`,
    ...inspected.files.map((file) => `  ${file}`),
  ];
}

/** 人类可读的失败输出：FAIL 行 + 提示行 + 文档路径。 */
export function formatFailure(code: string, message: string): string[] {
  return [
    `FAIL ${code} ${message}`,
    `提示：${hintForErrorCode(code)}`,
    `文档：${PLUGIN_CHECK_DOC}`,
  ];
}
