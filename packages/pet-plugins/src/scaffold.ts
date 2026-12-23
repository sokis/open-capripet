import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { validateManifest, type PluginTemplateId } from '@xpet/pet-plugin-sdk';
import { PluginInstallError } from './errors.ts';
import { inspectDirectory } from './inspect.ts';

export type ScaffoldTemplate = PluginTemplateId;

export interface ScaffoldOptions {
  id?: string;
  name?: string;
  template?: ScaffoldTemplate;
}

export function slugify(input: string): string {
  const value = input.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return value.length >= 2 && /^[a-z0-9]/.test(value) ? value : 'my-plugin';
}

interface TemplateSpec {
  /** 模板声明自己需要的能力；capabilities 必须是 permissions 的子集。 */
  capabilities: string[];
  permissions: string[];
  description: string;
  main: string;
  /** 追加到清单顶层的模板专属字段（panel / contributions 等）。 */
  manifest?: Record<string, unknown>;
}

/** 面板模板的清单片段：list + form 两个页面，各绑定一个 command。 */
const PANEL_MANIFEST = {
  panel: [
    {
      id: 'items',
      label: '清单',
      kind: 'list',
      zone: 'pet',
      order: 50,
      command: 'listItems',
    },
    {
      id: 'add',
      label: '添加',
      kind: 'form',
      zone: 'pet',
      order: 51,
      command: 'addItem',
      submitLabel: '添加',
      fields: [
        {
          key: 'title',
          label: '内容',
          type: 'text',
          required: true,
          maxLength: 60,
          placeholder: '比如：买牛奶',
        },
        {
          key: 'important',
          label: '标为重要',
          type: 'boolean',
          default: false,
        },
      ],
    },
  ],
  contributions: {
    commands: [
      { id: 'listItems', label: '读取清单' },
      { id: 'addItem', label: '添加清单项' },
      { id: 'removeItem', label: '删除清单项' },
    ],
  },
};

const TEMPLATES: Record<ScaffoldTemplate, TemplateSpec> = {
  hello: {
    capabilities: ['tray.contribution'],
    permissions: ['tray.contribution', 'notify.bubble'],
    description: '示例插件：在托盘加一项，点击让宠物冒泡。',
    main: `const item = ctx.tray.addItem({
  id: "hello",
  label: "打个招呼",
  onClick() {
    ctx.pet.bubble("你好，我是 " + ctx.id, { tone: "calm" });
  },
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
`,
  },
  reminder: {
    capabilities: ['tray.contribution'],
    permissions: ['tray.contribution', 'notify.bubble', 'plugin.timer'],
    description: '示例插件：托盘开关一个 30 分钟提醒。',
    main: `var timerId = 0;
var on = false;

var item = ctx.tray.addItem({
  id: "toggle",
  label: "30 分钟提醒：关",
  onClick() {
    if (on) {
      if (timerId) ctx.timer.clear(timerId);
      timerId = 0;
      on = false;
      ctx.tray.updateItem(item.id, { label: "30 分钟提醒：关" });
      ctx.pet.bubble("提醒已暂停", { tone: "calm" });
      return;
    }
    on = true;
    ctx.tray.updateItem(item.id, { label: "30 分钟提醒：开" });
    ctx.pet.bubble("30 分钟后提醒你", { tone: "calm" });
    timerId = ctx.timer.after(30 * 60 * 1000, function () {
      timerId = 0;
      on = false;
      ctx.tray.updateItem(item.id, { label: "30 分钟提醒：关" });
      ctx.pet.bubble("到点了", { tone: "warn" });
    });
  },
});
ctx.onDispose(function () { if (timerId) ctx.timer.clear(timerId); ctx.tray.removeItem(item.id); });
`,
  },
  notes: {
    capabilities: ['tray.contribution'],
    permissions: ['tray.contribution', 'notify.bubble', 'plugin.storage'],
    description: '示例插件：点击轮换一句话，并记住下一次位置。',
    main: `var NOTES = ["先做最重要的那一件。", "喝口水，再继续。", "休息不是偷懒，是续航。"];
var n = parseInt(ctx.storage.get("next"), 10);
var next = isNaN(n) ? 0 : n % NOTES.length;

var item = ctx.tray.addItem({
  id: "pick",
  label: "抽一张小纸条",
  onClick() {
    ctx.pet.bubble(NOTES[next], { tone: "calm" });
    next = (next + 1) % NOTES.length;
    ctx.storage.set("next", String(next));
  },
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
`,
  },
  events: {
    capabilities: ['tray.contribution'],
    permissions: ['tray.contribution', 'notify.bubble', 'kernel.events'],
    description: '示例插件：广播并订阅自己的 plugin.* 事件。',
    main: `var topic = "plugin." + ctx.id + ".ping";

var item = ctx.tray.addItem({
  id: "ping",
  label: "广播 ping",
  onClick() { ctx.events.emit(topic); },
});

ctx.events.on(topic, function () {
  ctx.pet.bubble("收到自己的 ping", { tone: "curious" });
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
`,
  },
  panel: {
    capabilities: ['plugin.storage'],
    permissions: ['plugin.storage'],
    description: '清单示例：list + form 两个面板页，用命令读写自己的清单。',
    manifest: PANEL_MANIFEST,
    main: `var KEY = "panel.items";

function loadItems() {
  var raw = ctx.storage.get(KEY);
  if (!raw) return [];
  try {
    var list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function saveItems(items) {
  ctx.storage.set(KEY, JSON.stringify(items));
}

function pad2(n) { return n < 10 ? "0" + n : String(n); }

function formatAt(ts) {
  var d = new Date(ts);
  if (isNaN(d.getTime())) return "刚刚";
  return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

ctx.commands.on("listItems", function () {
  var items = loadItems();
  var out = [];
  for (var i = items.length - 1; i >= 0 && out.length < 20; i--) {
    var it = items[i] || {};
    var rowId = String(it.id || ("i-" + i));
    out.push({
      id: rowId,
      title: String(it.title || "未命名"),
      meta: (it.important ? "重要 · " : "") + "添加于 " + formatAt(it.at),
      badge: "待办",
      actions: [
        {
          id: "remove",
          label: "删除",
          command: "removeItem",
          payload: { id: rowId },
          confirm: "删除这条？",
          danger: true,
        },
      ],
    });
  }
  return {
    ok: true,
    summary: items.length ? "共 " + items.length + " 条待办" : "清单还是空的，去「添加」写一条吧",
    empty: "还没有内容。切到「添加」写一条，或在对话里让 Bot 帮你加。",
    items: out,
  };
});

ctx.commands.on("addItem", function (raw) {
  var p = {};
  try { p = JSON.parse(raw) || {}; } catch (e) { p = {}; }
  var title = String(p.title == null ? "" : p.title).replace(/\\s+/g, " ").trim();
  if (!title) return { ok: false, error: "请填写内容" };
  if (title.length > 60) title = title.slice(0, 60);
  var items = loadItems();
  // 清单存在一个 storage 键里（宿主单值上限 8KB）；20 条 × 60 字足够放下。
  if (items.length >= 20) return { ok: false, error: "清单已满 20 条（模板上限），先删除一些再添加" };
  items.push({
    id: "i-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1679616).toString(36),
    title: title,
    important: p.important === true,
    at: Date.now(),
  });
  try {
    saveItems(items);
  } catch (e) {
    return { ok: false, error: "清单存不下了（存储空间已满），先清理一些再添加" };
  }
  return { ok: true, message: "已添加「" + title + "」" };
});

ctx.commands.on("removeItem", function (raw) {
  var p = {};
  try { p = JSON.parse(raw) || {}; } catch (e) { p = {}; }
  var id = String(p.id == null ? "" : p.id);
  var items = loadItems();
  var next = [];
  var removed = null;
  for (var i = 0; i < items.length; i++) {
    if (!removed && items[i] && String(items[i].id) === id) {
      removed = items[i];
      continue;
    }
    next.push(items[i]);
  }
  if (!removed) return { ok: false, error: "找不到这条内容" };
  try {
    saveItems(next);
  } catch (e) {
    return { ok: false, error: "清单存不下了，删除未生效" };
  }
  return { ok: true, message: "已删除「" + removed.title + "」" };
});
`,
  },
};

/** 在空目录里生成最小可运行插件（清单 + 代码 + 说明），返回生成结果。 */
export function scaffoldPlugin(dirInput: string, opts: ScaffoldOptions = {}): { id: string; dir: string } {
  const dir = resolve(dirInput);
  if (existsSync(dir) && readdirSync(dir).length) {
    throw new PluginInstallError('E_PLUGIN_PATH', `目录非空：${dir}`);
  }
  const id = opts.id || slugify(basename(dir));
  const name = opts.name || id;
  const template = TEMPLATES[opts.template || 'hello'];
  const manifest = {
    kind: 'plugin' as const,
    id,
    name,
    version: '0.1.0',
    apiVersion: 1,
    main: 'main.js',
    capabilities: template.capabilities,
    permissions: template.permissions,
    description: template.description,
    ...(template.manifest ?? {}),
  };
  const check = validateManifest(manifest);
  if (!check.ok) {
    throw new PluginInstallError(check.issues[0]?.code || 'E_PLUGIN_JSON', check.issues[0]?.message || '清单非法');
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  writeFileSync(join(dir, 'main.js'), template.main, 'utf8');
  writeFileSync(join(dir, 'README.md'), `# ${name}\n\n插件 id：\`${id}\`\n\n在小羯托盘「插件」→「插件管理…」→「加载开发插件…」选择本目录；改完保存会自动重载。\n\n提交前可运行 \`pnpm plugin:check <本目录>\` 做静态自检（只读，不执行插件）。\n`, 'utf8');
  // 生成后立刻用安装器同一套规则自检，避免作者拿到一个装不进去的模板。
  inspectDirectory(dir);
  return { id, dir };
}
