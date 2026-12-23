// gates/w3-kit.js — W3 门禁夹具与契约常量（w3.js 专用；不随 .app 交付）。
// 夹具 w3-fixture 走 manager.loadDev(userData/w3-fixture)：ES5 + QuickJS 沙箱，真 tray/event/task/command。
"use strict";

const FIXTURE_ID = "w3-fixture";
const FIXTURE_NAME = "W3 夹具";
const TASK_TITLE = "W3 夹具任务";
const NOTE_TEXT = "W3 注记";
const NOTE_TEXT2 = "W3 二次注记";
const TRAY_IDS = ["ping", "burst", "big", "deep", "spoof", "foreign", "loop"];
const TRAY_LABELS = ["W3 ping", "W3 burst", "W3 big", "W3 deep", "W3 spoof", "W3 foreign", "W3 loop"];

const INDEX_KINDS = ["panel", "settings", "command", "botTool", "tray", "event", "task"];
const INDEX_KEYS = ["ok", "generatedAt", "lifecycleVersion", "filter", "summary", "bySource", "items", "hostSubscriptions", "recentEvents"];
const SUMMARY_KEYS = [
  "sources", "enabledSources", "panels", "settings", "commands", "commandHandlers", "botTools",
  "trayItems", "eventSubscriptions", "tasks", "openTasks", "hostSubscriptions", "hostSubscribers",
  "timers", "storageKeys", "eventDrops",
];
const SUMMARY_COUNT_PAIRS = [
  ["panels", "panels"], ["settings", "settings"], ["commands", "commands"],
  ["commandHandlers", "commandHandlers"], ["botTools", "botTools"], ["trayItems", "trayItems"],
  ["eventSubscriptions", "eventSubscriptions"], ["tasks", "tasks"], ["openTasks", "openTasks"],
  ["timers", "timers"], ["storageKeys", "storageKeys"],
];
const SOURCE_KEYS = ["pluginId", "pluginName", "source", "builtin", "tier", "enabled", "lastError", "counts"];
const COUNT_KEYS = [
  "panels", "settings", "commands", "commandHandlers", "botTools", "trayItems",
  "eventSubscriptions", "tasks", "openTasks", "timers", "storageKeys",
];
const ITEM_KEYS = ["id", "kind", "pluginId", "pluginName", "source", "enabled", "label", "state", "detail"];
const DETAIL_KEYS = {
  panel: ["kind", "zone"],
  settings: ["key", "type"],
  command: ["command", "handler"],
  botTool: ["command"],
  tray: ["enabled"],
  event: ["topic"],
  task: ["status", "dueAt", "createdAt"],
};
const DROPS_KEYS = ["rate", "size", "depth", "acl", "loop"];
const RECEIPT_KEYS = ["topic", "source", "at", "payload"];
const RECENT_KEYS = ["topic", "source", "at", "bytes"];
const PLUGIN_VIEW_KEYS = ["id", "name", "version", "description", "enabled", "builtin", "dev", "tier", "defaultEnabled"];

/** 夹具清单：id w3-fixture、名「W3 夹具」、1 settings / 1 panel(list) / 3 commands / 1 botTool / tray7 / note 事件 / task。 */
const FIXTURE_MANIFEST = {
  kind: "plugin",
  id: FIXTURE_ID,
  name: FIXTURE_NAME,
  version: "1.0.0",
  apiVersion: 1,
  main: "main.js",
  author: "W3 门禁",
  tier: "opt-in",
  description: "W3 门禁夹具：统一贡献索引、宿主订阅与事件 ACL。",
  capabilities: ["kernel.events", "plugin.storage", "plugin.settings", "tray.contribution", "assistant.task", "notify.bubble"],
  permissions: ["kernel.events", "plugin.storage", "plugin.settings", "tray.contribution", "assistant.task", "notify.bubble"],
  settings: [
    { key: "step", label: "步长", type: "number", default: 1, min: 1, max: 10, step: 1 },
  ],
  panel: [
    { id: "home", label: "W3 面板", kind: "list", zone: "pet", order: 60, command: "w3Panel" },
  ],
  contributions: {
    commands: [
      { id: "w3Panel", label: "读取 W3 列表" },
      { id: "w3Ping", label: "W3 ping" },
      { id: "w3Tool", label: "W3 工具" },
    ],
    botTools: [
      {
        id: "ping",
        label: "W3 Ping 工具",
        description: "门禁夹具：触发 W3 ping 事件（宿主订阅验收入口）。",
        command: "w3Ping",
        parameters: { type: "object", properties: {} },
      },
    ],
  },
};

/** 夹具 main.js：ES5 兼容 QuickJS；只用 ctx.*（无 require/DOM/模板字符串/箭头函数/repeat）。 */
const FIXTURE_MAIN = [
  "// W3 门禁夹具：索引 7 类声明 + 宿主订阅 + 事件 ACL + 限额探针（ES5 / QuickJS）。",
  "function parseArg(raw) {",
  "  if (typeof raw === 'string' && raw) { try { return JSON.parse(raw); } catch (e) { return {}; } }",
  "  if (raw && typeof raw === 'object') return raw;",
  "  return {};",
  "}",
  "function repeat(s, n) {",
  "  var out = '';",
  "  for (var i = 0; i < n; i += 1) out += s;",
  "  return out;",
  "}",
  "function emit(topic, payload) {",
  "  try { ctx.events.emit(topic, payload); } catch (e) { /* 静默拒绝由内核 ACL 决定 */ }",
  "}",
  "ctx.commands.on('w3Panel', function () {",
  "  return { ok: true, items: [{ id: 'a', label: 'A' }] };",
  "});",
  "ctx.commands.on('w3Ping', function () {",
  "  emit('plugin.w3-fixture.ping', { n: 1 });",
  "  emit('plugin.command.done', { ok: true, command: 'w3Ping' });",
  "  return { ok: true };",
  "});",
  "ctx.commands.on('w3Tool', function () { return { ok: true }; });",
  "// 只允许 note；chat.clear / weather 应被内核 ACL 拒绝（订阅失败，回调永不触发）。",
  "ctx.events.on('plugin.host.note', function (raw) {",
  "  var p = parseArg(raw);",
  "  try { ctx.storage.set('note_seen', p && p.text != null ? String(p.text) : ''); } catch (e) { /* ignore */ }",
  "});",
  "ctx.events.on('plugin.host.chat.clear', function () {",
  "  try { ctx.storage.set('chat_leak', '1'); } catch (e) { /* ignore */ }",
  "});",
  "ctx.events.on('plugin.host.weather', function () {",
  "  try { ctx.storage.set('weather_leak', '1'); } catch (e) { /* ignore */ }",
  "});",
  "var trayDefs = [",
  "  { id: 'ping', label: 'W3 ping', onClick: function () {",
  "      emit('plugin.w3-fixture.ping', { n: 2 });",
  "      emit('plugin.command.done', { ok: true, command: 'w3Ping' });",
  "    } },",
  "  { id: 'burst', label: 'W3 burst', onClick: function () {",
  "      for (var i = 0; i < 70; i += 1) emit('plugin.w3-fixture.ping', { n: i });",
  "    } },",
  "  { id: 'big', label: 'W3 big', onClick: function () {",
  "      emit('plugin.w3-fixture.ping', { blob: repeat('x', 5000) });",
  "    } },",
  "  { id: 'deep', label: 'W3 deep', onClick: function () {",
  "      emit('plugin.w3-fixture.ping', { a: { b: { c: { d: { e: 1 } } } } });",
  "    } },",
  "  { id: 'spoof', label: 'W3 spoof', onClick: function () {",
  "      emit('plugin.host.chat', { text: 'W3 spoof' });",
  "    } },",
  "  { id: 'foreign', label: 'W3 foreign', onClick: function () {",
  "      emit('plugin.foreign-x.ping', { n: 7 });",
  "    } },",
  "  { id: 'loop', label: 'W3 loop', onClick: function () {",
  "      emit('plugin.w3-fixture.loop', { n: 1 });",
  "    } },",
  "];",
  "for (var t = 0; t < trayDefs.length; t += 1) ctx.tray.addItem(trayDefs[t]);",
  "// 任务只在首次加载时建一次：停用/重启用不丢也不复制（数据保留语义）。",
  "if (ctx.storage.get('seeded') !== '1') {",
  "  ctx.task.add({ title: 'W3 夹具任务', dueMin: 60 });",
  "  ctx.storage.set('seeded', '1');",
  "}",
  "ctx.onDispose(function () {",
  "  var ids = ['ping', 'burst', 'big', 'deep', 'spoof', 'foreign', 'loop'];",
  "  for (var i = 0; i < ids.length; i += 1) {",
  "    try { ctx.tray.removeItem(ids[i]); } catch (e) { /* ignore */ }",
  "  }",
  "});",
  "",
].join("\n");

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** 对象键集合恰好等于 keys（顺序无关）。 */
function keysExactly(obj, keys) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  const actual = Object.keys(obj);
  return actual.length === keys.length && keys.every((k) => hasOwn(obj, k));
}

/** 对象键都在 keys 白名单内（用于允许可选键的对象）。 */
function keysWithin(obj, keys) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  return Object.keys(obj).every((k) => keys.includes(k));
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 与 panel-activity.js 的 contribSummaryText 同一格式：断言 DOM 汇总文本真的来自索引。 */
function expectedSummaryText(s) {
  const n = (v) => Number(v) || 0;
  return [
    `来源 ${n(s.sources)}（启用 ${n(s.enabledSources)}）`,
    `面板 ${n(s.panels)}`,
    `设置 ${n(s.settings)}`,
    `命令 ${n(s.commands)}（已注册 ${n(s.commandHandlers)}）`,
    `Bot 工具 ${n(s.botTools)}`,
    `托盘 ${n(s.trayItems)}`,
    `事件 ${n(s.eventSubscriptions)}`,
    `任务 ${n(s.tasks)}（未完成 ${n(s.openTasks)}）`,
    `宿主订阅 ${n(s.hostSubscriptions)}（回调 ${n(s.hostSubscribers)}）`,
  ].join(" · ");
}

module.exports = {
  FIXTURE_ID, FIXTURE_NAME, TASK_TITLE, NOTE_TEXT, NOTE_TEXT2, TRAY_IDS, TRAY_LABELS,
  INDEX_KINDS, INDEX_KEYS, SUMMARY_KEYS, SUMMARY_COUNT_PAIRS, SOURCE_KEYS, COUNT_KEYS,
  ITEM_KEYS, DETAIL_KEYS, DROPS_KEYS, RECEIPT_KEYS, RECENT_KEYS, PLUGIN_VIEW_KEYS,
  FIXTURE_MANIFEST, FIXTURE_MAIN,
  keysExactly, keysWithin, sameJson, expectedSummaryText,
};
