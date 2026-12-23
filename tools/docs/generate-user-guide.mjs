#!/usr/bin/env node
// 从项目现行契约生成用户手册；正文在模板里，功能清单不手工复制。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATE = path.join(ROOT, "tools/docs/user-guide.template.md");
const OUTPUT = path.join(ROOT, "docs/USER_GUIDE.md");
const require = createRequire(import.meta.url);
const { FEATURES } = require(path.join(ROOT, "apps/desktop/runtime/src/catalog/features.js"));
const { listToolSummaries } = require(path.join(ROOT, "apps/desktop/runtime/src/bot/tool-contracts.js"));

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
const md = (value) => String(value == null ? "" : value)
  .replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim();
const inlineCode = (value) => `\`${String(value).replace(/`/g, "\\`")}\``;
const dirs = (rel) => {
  const dir = path.join(ROOT, rel);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
};
const unique = (items, label) => {
  const ids = items.map((item) => item.id || item.name);
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length) {
    throw new Error(`${label}存在空 id 或重复 id`);
  }
  return items;
};
const table = (headers, rows) => [
  `| ${headers.join(" | ")} |`,
  `| ${headers.map(() => "---").join(" | ")} |`,
  ...rows.map((row) => `| ${row.map(md).join(" | ")} |`),
].join("\n");

const runtimePackage = readJson("apps/desktop/runtime/package.json");
const botTools = unique(listToolSummaries(), "Bot 工具");
const externalTools = unique(readJson("docs/agent/tools.json").tools, "外部 Agent 工具");
const builtinPlugins = unique(dirs("plugins/builtin").map((id) => ({
  ...readJson(`plugins/builtin/${id}/plugin.json`), directory: id,
})), "内置插件");
const examplePlugins = unique(dirs("plugins/examples").map((id) => ({
  ...readJson(`plugins/examples/${id}/plugin.json`), directory: id,
})), "示例插件");
const extensionDirs = dirs("extensions");
const extensions = unique(extensionDirs.map((id) => ({
  ...readJson(`extensions/${id}/extension.json`), directory: id,
})), "资料片");
const envs = unique(dirs("envs").map((id) => ({
  ...readJson(`envs/${id}/env.json`), directory: id,
})), "情境");
const packs = unique(dirs("packs")
  .filter((id) => id !== "test-pixel" && !id.startsWith("test-"))
  .map((id) => ({ ...readJson(`packs/${id}/pack.json`), directory: id })), "宠物包");

function spriteStats(directory, sprites, animations) {
  const rel = sprites || "sprites/atlas.json";
  const spritePath = path.join(ROOT, directory, rel);
  if (fs.existsSync(spritePath)) {
    const data = JSON.parse(fs.readFileSync(spritePath, "utf8"));
    if (data.states) {
      return {
        states: Object.keys(data.states),
        frames: Number(data.frameCount) || Object.values(data.states)
          .reduce((sum, state) => sum + (Number(state.frames) || 0), 0),
      };
    }
    if (data.sheets) {
      return {
        states: Object.keys(data.sheets),
        frames: Object.values(data.sheets)
          .reduce((sum, sheet) => sum + (Array.isArray(sheet.frames) ? sheet.frames.length : 0), 0),
      };
    }
  }
  return { states: Object.keys(animations || {}), frames: 0 };
}

const packRows = packs.map((pack) => {
  const stats = spriteStats(`packs/${pack.directory}`, "sprites/atlas.json", pack.animations);
  return { pack, stats };
});
const extensionRows = extensions.map((extension) => {
  const stats = spriteStats(`extensions/${extension.directory}`, extension.sprites, {});
  const actionData = readJson(`extensions/${extension.directory}/${extension.actions || "actions.json"}`);
  const labels = new Map((actionData.actions || []).map((action) => [action.id, action.label || action.id]));
  return { extension, stats, labels };
});
const capricorn = packRows.find(({ pack }) => pack.id === "capricorn");
if (!capricorn) throw new Error("找不到内置 capricorn 宠物包");
if (!FEATURES.length || !botTools.length || !packRows.length) throw new Error("功能清单为空，拒绝生成手册");

const MANAGE_LABEL = {
  todo: "助理面板 › 待办",
  general: "设置 › 通用",
  rules: "设置 › 提醒规则",
  packs: "宠物 › 宠物包",
  plugins: "宠物 › 插件",
  memory: "宠物 › 记忆",
  stories: "宠物 › 剧情",
  advanced: "设置 › 高级与开发者",
  settings: "设置",
};
const CATEGORY_LABEL = {
  meta: "能力发现与带路",
  pet: "宠物控制与读取",
  todo: "待办",
  reminder: "提醒与日程",
  note: "随手记",
  memory: "记忆与后续事项",
  workspace: "小桌子",
  folder: "用户授权文件夹",
  media: "用户选图",
  screen: "屏幕",
  routine: "例程管理",
  skill: "技能模板",
  setting: "设置与状态",
  plugin: "插件任务",
  plugin_admin: "插件管理",
  worklog: "工作日志",
  run: "运行回执",
  automation: "自动化",
  rule: "提醒规则",
  voice: "语音",
  inbound: "入站状态",
  location: "天气位置",
  card: "卡片操作",
  ai: "AI 状态",
  pack: "宠物包与皮肤",
  env: "情境",
  external: "外部链接",
  assistant: "其他助理能力",
  platform: "其他平台能力",
  other: "其他",
};
const RISK_LABEL = { low: "低", medium: "中", high: "高" };

function enabledLabel(item) {
  if (item.tier === "core") return "始终启用";
  if (item.defaultEnabled === true) return item.toggleable === false ? "默认开启" : "默认开启，可停用";
  return "默认关闭，需启用";
}

function envTrigger(env) {
  const parts = [];
  const scenes = { work: "办公", home: "居家", away: "外出", leisure: "娱乐", social: "交流", rest: "休息" };
  const weather = { rain: "下雨", snow: "下雪", storm: "雷暴", wind: "刮风", clear: "晴天" };
  for (const scene of env.when?.assistantScene || []) parts.push(`场景：${scenes[scene] || scene}`);
  for (const time of env.when?.time || []) parts.push(`时间：${time.from}–${time.to}`);
  for (const kind of env.when?.weather || []) parts.push(`天气：${weather[kind] || kind}`);
  return parts.join("；") || "按配置匹配";
}

function envEffect(env) {
  const parts = [];
  const speed = env.override?.mul?.behaviors?.roam?.speedScale;
  if (speed !== undefined) parts.push(`漫游速度 ×${speed}`);
  if (env.override?.bubble?.enabled === false) parts.push("关闭气泡");
  if (env.override?.behaviors?.micro?.enabled === false) parts.push("关闭微动作");
  if (!parts.length) parts.push("调整行为参数倍率");
  return parts.join("；");
}

const sections = {
  "version-info": () => [
    `> 适用版本：**v${runtimePackage.version}**  `,
    "> 本文件由 `pnpm docs:guide` 根据当前源码生成；请勿直接修改生成文件。",
  ].join("\n"),

  "feature-snapshot": () => table(["清单", "当前数量"], [
    ["内置宠物包", `${packRows.length} 个；小羯 ${capricorn.stats.states.length} 个状态 / ${capricorn.stats.frames} 帧`],
    ["资料片", `${extensionRows.length} 个；共增加 ${extensionRows.reduce((sum, row) => sum + row.stats.states.length, 0)} 个主题状态`],
    ["情境", `${envs.length} 个`],
    ["宿主功能目录", `${FEATURES.length} 项（含核心、默认与可选能力）`],
    ["内置插件", `${builtinPlugins.length} 个`],
    ["示例插件", `${examplePlugins.length} 个`],
    ["内嵌 AI Bot 静态工具", `${botTools.length} 个；插件工具另按启用情况动态增加`],
    ["外部 Agent 工具", `${externalTools.filter((tool) => tool.status === "active").length} 个可用 / ${externalTools.filter((tool) => tool.status === "planned").length} 个规划中`],
  ]),

  "host-features": () => table(["分类", "功能", "默认状态", "入口", "说明"], FEATURES.map((feature) => [
    feature.category,
    feature.name,
    enabledLabel(feature),
    MANAGE_LABEL[feature.manage] || "设置 › 发现",
    feature.description,
  ])),

  "content-catalog": () => [
    "### 内置宠物包",
    "",
    table(["宠物包", "版本", "状态", "帧数", "语言"], packRows.map(({ pack, stats }) => [
      pack.name,
      pack.version,
      stats.states.length,
      stats.frames || "见素材清单",
      (pack.persona?.languages || [pack.persona?.language || "zh"]).join(" / "),
    ])),
    "",
    "### 资料片",
    "",
    table(["资料片", "版本", "新增状态", "动作"], extensionRows.map(({ extension, stats, labels }) => [
      extension.name,
      extension.version,
      stats.states.length,
      stats.states.map((state) => labels.get(state) || state).join("、"),
    ])),
    "",
    "### 情境",
    "",
    table(["情境", "触发条件", "主要效果"], envs.map((env) => [
      env.name, envTrigger(env), envEffect(env),
    ])),
  ].join("\n"),

  "plugin-catalog": () => [
    "### 内置插件",
    "",
    table(["插件", "默认状态", "说明"], builtinPlugins.map((plugin) => [
      plugin.name, enabledLabel(plugin), plugin.description,
    ])),
    "",
    "### 随包示例插件",
    "",
    table(["示例", "面板 / Bot 工具", "说明"], examplePlugins.map((plugin) => {
      const panels = Array.isArray(plugin.panel) ? plugin.panel.length : 0;
      const tools = Array.isArray(plugin.contributions?.botTools) ? plugin.contributions.botTools.length : 0;
      const contributions = [
        panels ? `${panels} 个面板` : "",
        tools ? `${tools} 个 Bot 工具` : "",
      ].filter(Boolean).join(" · ") || "基础能力示例";
      return [plugin.name, contributions, plugin.description];
    })),
  ].join("\n"),

  "bot-tools": () => {
    const groups = new Map();
    for (const tool of botTools) {
      const category = tool.category || "other";
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(tool);
    }
    const order = [...Object.keys(CATEGORY_LABEL), ...[...groups.keys()].filter((key) => !CATEGORY_LABEL[key])];
    return order.filter((category) => groups.has(category)).map((category) => {
      const tools = groups.get(category);
      return [
        `#### ${CATEGORY_LABEL[category] || category}（${tools.length}）`,
        "",
        table(["工具", "标识", "风险 / 执行策略"], tools.map((tool) => {
          const risk = RISK_LABEL[tool.risk] || tool.risk;
          const policy = tool.policy === "ask" ? "需确认" : "直接使用";
          const session = tool.canSession ? "；可本会话允许" : "";
          return [tool.label, inlineCode(tool.name), `${risk}风险 · ${policy}${session}`];
        })),
      ].join("\n");
    }).join("\n\n");
  },

  "external-agent": () => {
    const active = externalTools.filter((tool) => tool.status === "active");
    const planned = externalTools.filter((tool) => tool.status === "planned");
    return [
      `当前登记 ${externalTools.length} 个工具：**${active.length} 个可用，${planned.length} 个规划中**。规划中不代表已经可用；写入工具还需要应用在运行并取得对应权限。`,
      "",
      table(["可用工具", "标识", "权限"], active.map((tool) => [
        tool.title, inlineCode(tool.id), tool.permission ? inlineCode(tool.permission) : "只读，无需额外权限",
      ])),
    ].join("\n");
  },
};

const template = fs.readFileSync(TEMPLATE, "utf8");
const seen = new Set();
const rendered = template.replace(/<!--\s*@generated:([a-z0-9-]+)\s*-->/g, (_, name) => {
  if (!sections[name]) throw new Error(`未知的手册生成区块：${name}`);
  seen.add(name);
  return sections[name]();
});
const missing = Object.keys(sections).filter((name) => !seen.has(name));
if (missing.length) throw new Error(`模板缺少生成区块：${missing.join(", ")}`);
const output = `${rendered.trimEnd()}\n`;

if (process.argv.includes("--check")) {
  const current = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, "utf8") : "";
  if (current !== output) {
    console.error("用户手册与当前源码不一致。请运行：pnpm docs:guide");
    process.exitCode = 1;
  } else {
    console.log(`用户手册已是最新：v${runtimePackage.version}，${FEATURES.length} 项宿主功能，${botTools.length} 个 Bot 工具`);
  }
} else {
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  if (!fs.existsSync(OUTPUT) || fs.readFileSync(OUTPUT, "utf8") !== output) {
    fs.writeFileSync(OUTPUT, output);
  }
  console.log(`已生成 ${path.relative(ROOT, OUTPUT)}：v${runtimePackage.version}，${FEATURES.length} 项宿主功能，${botTools.length} 个 Bot 工具`);
}
