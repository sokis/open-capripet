"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { registerPluginIpc } = require("../../src/plugin-host/ipc.js");

const FIELDS = [
  { key: "title", label: "标题", type: "text", required: true, maxLength: 60, placeholder: "比如：写完周报" },
  { key: "dueMin", label: "时长", type: "number", min: 1, max: 1440, step: 1, default: 25 },
  { key: "mode", label: "模式", type: "select", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], default: "a" },
  { key: "startNow", label: "立即开始", type: "boolean", default: true },
];

const COMMANDS = ["focusPanel", "addFocusTask", "finishFocus", "startFocus", "completeFocusTask"];

function makeHarness(overrides = {}) {
  const state = {
    calls: [],
    // 默认命令返回：list 用「带 items」，form/action 用「带 message」——测试里按需覆盖。
    result: { ok: true, result: { ok: true, items: [] } },
    running: new Set(["focus-timer"]),
    plugins: [{
      id: "focus-timer",
      name: "专注教练",
      version: "2.0.0",
      dir: "/tmp/focus-timer",
      panel: [
        { id: "focus", label: "专注", kind: "list", zone: "pet", command: "focusPanel" },
        { id: "newtask", label: "新任务", kind: "form", zone: "pet", command: "addFocusTask", submitLabel: "创建", fields: FIELDS },
        { id: "about", label: "说明", kind: "info", zone: "pet" },
      ],
      contributions: { commands: COMMANDS.map((id) => ({ id, label: id })) },
    }],
    ...overrides,
  };
  const pluginManager = {
    root: "/tmp/plugins",
    devInbox: "/tmp/plugins-dev",
    list: () => state.plugins,
    isRunning: (id) => state.running.has(id),
    callCommand: (id, command, payload) => {
      state.calls.push({ id, command, payload: JSON.parse(JSON.stringify(payload)) });
      return typeof state.result === "function" ? state.result(id, command, payload) : state.result;
    },
    listTasks: () => [],
    completeTask: () => false,
    failTask: () => false,
    setSetting: () => ({ ok: true }),
    setEnabled: async () => ({ ok: true }),
    reloadPlugin: async () => ({ ok: true }),
    reload: async () => {},
    loadDev: async () => ({ ok: true }),
    install: async () => ({ id: "x", name: "X" }),
    uninstall: async () => {},
  };
  const handlers = {};
  const ipcMain = { handle: (channel, fn) => { handlers[channel] = fn; } };
  const scaffoldCalls = [];
  const deps = {
    pluginManager,
    CAPABILITY_CATALOG: [{ label: "存储", permission: "plugin.storage", summary: "记点东西" }],
    listExamples: () => [{ id: "focus-timer", name: "专注教练" }],
    findExample: (id) => (id === "focus-timer" ? { id, name: "专注教练", dir: "/tmp/examples/focus-timer" } : null),
    scaffoldPlugin: (dir, opts) => { scaffoldCalls.push({ dir, opts }); return { id: "new-plugin", dir }; },
    packPlugin: (dir, out) => ({ out, files: 2 }),
  };

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-panel-ipc-"));
  const dialogs = {
    open: { canceled: true, filePaths: [] },
    save: { canceled: true, filePath: "" },
    message: { response: 5 },
  };
  registerPluginIpc({
    deps, ipcMain,
    app: { getPath: () => base },
    path, fs,
    shell: { openPath: async () => "" },
    clipboard: { writeText: () => {} },
    showOpenDialog: async () => dialogs.open,
    showSaveDialog: async () => dialogs.save,
    showMessageBox: async () => dialogs.message,
  });
  return {
    state, deps, pluginManager, handlers, scaffoldCalls, dialogs, base,
    invoke: (channel, ...args) => handlers[channel]({}, ...args),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

describe("插件中心 IPC 迁移（plugin-host/ipc.js）", () => {
  it("注册全部既有插件通道 + 3 个 W2 面板通道", () => {
    const h = makeHarness();
    try {
      const expected = [
        "plugin:list", "plugin:install", "plugin:loadDev", "plugin:new", "plugin:catalog",
        "plugin:installExample", "plugin:copyExample", "plugin:openExample", "plugin:tasks",
        "plugin:taskDone", "plugin:taskFail", "plugin:setSetting", "plugin:openInbox",
        "plugin:copyPrompt", "plugin:export", "plugin:uninstall", "plugin:setEnabled",
        "plugin:reload", "plugin:openDir", "plugin:logs", "plugin:refresh",
        "plugin:panelLoad", "plugin:panelSubmit", "plugin:panelAction",
      ];
      for (const channel of expected) assert.equal(typeof h.handlers[channel], "function", `${channel} 未注册`);
    } finally {
      h.cleanup();
    }
  });

  it("既有通道行为保持：list / catalog / tasks / setSetting 校验 / logs", async () => {
    const h = makeHarness();
    try {
      const list = await h.invoke("plugin:list");
      assert.equal(list.ok, true);
      assert.equal(list.plugins[0].id, "focus-timer");

      const catalog = await h.invoke("plugin:catalog");
      assert.equal(catalog.ok, true);
      assert.equal(catalog.capabilities[0].permission, "plugin.storage");
      assert.equal(catalog.examples[0].id, "focus-timer");

      assert.deepEqual(await h.invoke("plugin:tasks"), { ok: true, tasks: [] });
      assert.equal((await h.invoke("plugin:setSetting", 1, "k", 2)).code, "E_PLUGIN_SETTINGS");
      assert.equal((await h.invoke("plugin:openDir", "missing")).error, "找不到插件目录");

      fs.mkdirSync(path.join(h.base, "plugin-logs"), { recursive: true });
      fs.writeFileSync(path.join(h.base, "plugin-logs", "focus-timer.log"), "a\nb\n", "utf8");
      assert.equal((await h.invoke("plugin:logs", "focus-timer")).lines, "a\nb");
      assert.equal((await h.invoke("plugin:logs", "nope")).lines, "（还没有日志）");

      const prompt = await h.invoke("plugin:copyPrompt");
      assert.equal(prompt.ok, true);
    } finally {
      h.cleanup();
    }
  });

  it("plugin:new：菜单第 5 项是面板示例（response 4 → template 'panel'）；取消索引 5；显式模板不再弹菜单", async () => {
    const h = makeHarness();
    try {
      h.dialogs.open = { canceled: false, filePaths: [path.join(h.base, "new-plugin")] };
      h.dialogs.message = { response: 4 };
      const r = await h.invoke("plugin:new", undefined);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(h.scaffoldCalls[0], { dir: path.join(h.base, "new-plugin"), opts: { template: "panel" } });

      h.dialogs.message = { response: 5 };
      const canceled = await h.invoke("plugin:new", "bogus");
      assert.deepEqual(canceled, { ok: false, canceled: true });

      h.dialogs.message = { response: 0 };
      await h.invoke("plugin:new", "panel");
      assert.deepEqual(h.scaffoldCalls.at(-1).opts, { template: "panel" }, "显式模板直通，不弹菜单");
    } finally {
      h.cleanup();
    }
  });
});

describe("plugin:panelLoad", () => {
  const listResult = {
    ok: true,
    summary: " 共 2 个待专注任务 ",
    empty: "还没有内容",
    items: [
      { id: "t-1", title: "写周报", badge: "待专注", actions: [
        { label: "开始", command: "startFocus", payload: { taskId: "t-1" } },
        { label: "越权", command: "notDeclared", payload: {} },
      ] },
      { id: "t-2", title: "   " },
    ],
  };

  it("happy path：按 panel.command 调 callCommand({}) → 归一化 panel；未声明 action 被丢弃", async () => {
    const h = makeHarness();
    h.state.result = { ok: true, result: listResult };
    try {
      const r = await h.invoke("plugin:panelLoad", "focus-timer", "focus");
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(h.state.calls, [{ id: "focus-timer", command: "focusPanel", payload: {} }]);
      assert.equal(r.panel.summary, "共 2 个待专注任务");
      assert.equal(r.panel.empty, "还没有内容");
      assert.equal(r.panel.items.length, 1);
      assert.deepEqual(r.panel.items[0].actions, [{
        id: "startFocus", label: "开始", command: "startFocus", payload: { taskId: "t-1" }, confirm: "", danger: false,
      }]);
    } finally {
      h.cleanup();
    }
  });

  it("插件不存在 → E_PLUGIN_NOT_FOUND；停用 → E_PLUGIN_DISABLED；不存在/类型不符 → E_PANEL_UNKNOWN", async () => {
    const h = makeHarness();
    try {
      const missing = await h.invoke("plugin:panelLoad", "nope", "focus");
      assert.deepEqual({ ...missing }, { ok: false, error: "插件不存在或已卸载", code: "E_PLUGIN_NOT_FOUND" });

      h.state.running.delete("focus-timer");
      const disabled = await h.invoke("plugin:panelLoad", "focus-timer", "focus");
      assert.equal(disabled.ok, false);
      assert.equal(disabled.code, "E_PLUGIN_DISABLED");
      assert.equal(disabled.error, "插件未启用，请先在插件中心启用");
      assert.equal(h.state.calls.length, 0, "停用时不能调插件命令");

      h.state.running.add("focus-timer");
      const unknown = await h.invoke("plugin:panelLoad", "focus-timer", "no-such-panel");
      assert.equal(unknown.code, "E_PANEL_UNKNOWN");
      assert.equal((await h.invoke("plugin:panelLoad", "focus-timer", "newtask")).code, "E_PANEL_UNKNOWN", "form 页面不能当 list 读");
      assert.equal((await h.invoke("plugin:panelLoad", "focus-timer", "about")).code, "E_PANEL_UNKNOWN", "info 页面不支持 list 协议");
      assert.equal((await h.invoke("plugin:panelLoad", null, "focus")).code, "E_PLUGIN_NOT_FOUND");
      assert.equal(h.state.calls.length, 0);
    } finally {
      h.cleanup();
    }
  });

  it("panel.command 未声明 → E_COMMAND_UNKNOWN，绝不调用 callCommand", async () => {
    const h = makeHarness();
    try {
      h.state.plugins[0].panel[0].command = "sneaky";
      const r = await h.invoke("plugin:panelLoad", "focus-timer", "focus");
      assert.equal(r.ok, false);
      assert.equal(r.code, "E_COMMAND_UNKNOWN");
      assert.equal(h.state.calls.length, 0);
    } finally {
      h.cleanup();
    }
  });

  it("命令通道错误码保留并给出可读文案（E_COMMAND_FAILED / E_RESULT_LIMIT / E_COMMAND_UNKNOWN）", async () => {
    const h = makeHarness();
    try {
      for (const code of ["E_COMMAND_FAILED", "E_RESULT_LIMIT", "E_COMMAND_UNKNOWN", "E_PAYLOAD_LIMIT"]) {
        h.state.result = { ok: false, code };
        const r = await h.invoke("plugin:panelLoad", "focus-timer", "focus");
        assert.equal(r.ok, false);
        assert.equal(r.code, code);
        assert.equal(typeof r.error, "string");
        assert.ok(r.error.length > 0);
        assert.equal(r.error, require("../../src/plugin-host/panel-data.js").panelErrorText(code));
      }
    } finally {
      h.cleanup();
    }
  });

  it("插件返回 {ok:false,error} → E_PANEL_FAILED（用插件文案）；格式非法 → E_PANEL_DATA", async () => {
    const h = makeHarness();
    try {
      h.state.result = { ok: true, result: { ok: false, error: "  读不到任务\u0007 " } };
      const failed = await h.invoke("plugin:panelLoad", "focus-timer", "focus");
      assert.equal(failed.ok, false);
      assert.equal(failed.code, "E_PANEL_FAILED");
      assert.equal(failed.error, "读不到任务");

      h.state.result = { ok: true, result: { ok: true, items: "不是数组" } };
      const bad = await h.invoke("plugin:panelLoad", "focus-timer", "focus");
      assert.equal(bad.ok, false);
      assert.equal(bad.code, "E_PANEL_DATA");
      assert.equal(bad.error, "插件返回的数据格式不正确");
    } finally {
      h.cleanup();
    }
  });
});

describe("plugin:panelSubmit", () => {
  it("happy path：按 fields 清洗并补默认值/未知键，再交给 panel.command；成功 message 透传", async () => {
    const h = makeHarness();
    h.state.result = { ok: true, result: { ok: true, message: " 已创建「写周报」 " } };
    try {
      const r = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", {
        title: "  写周报  ", dueMin: "30", startNow: false, extra: "drop",
      });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(r, { ok: true, message: "已创建「写周报」" });
      assert.deepEqual(h.state.calls, [{
        id: "focus-timer", command: "addFocusTask",
        payload: { title: "写周报", dueMin: 30, mode: "a", startNow: false },
      }]);
    } finally {
      h.cleanup();
    }
  });

  it("缺省提交：用 manifest 默认值；成功无 message → 已完成", async () => {
    const h = makeHarness();
    h.state.result = { ok: true, result: { ok: true } };
    try {
      const r = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "A" });
      assert.deepEqual(r, { ok: true, message: "已完成" });
      assert.deepEqual(h.state.calls[0].payload, { title: "A", dueMin: 25, mode: "a", startNow: true });
    } finally {
      h.cleanup();
    }
  });

  it("表单值非法 → E_PANEL_INPUT + field + 「label」中文文案；不调用命令、无副作用", async () => {
    const h = makeHarness();
    try {
      const empty = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "   " });
      assert.equal(empty.ok, false);
      assert.equal(empty.code, "E_PANEL_INPUT");
      assert.equal(empty.field, "title");
      assert.match(empty.error, /^「标题」/);

      const range = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "A", dueMin: 5000 });
      assert.equal(range.code, "E_PANEL_INPUT");
      assert.equal(range.field, "dueMin");
      assert.match(range.error, /^「时长」/);

      const select = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "A", mode: "z" });
      assert.equal(select.field, "mode");
      assert.match(select.error, /^「模式」/);

      const bool = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "A", startNow: "yes" });
      assert.equal(bool.field, "startNow");
      assert.match(bool.error, /^「立即开始」/);

      const tooLong = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "x".repeat(61) });
      assert.equal(tooLong.field, "title");
      assert.equal(h.state.calls.length, 0, "校验失败不能调插件命令");
    } finally {
      h.cleanup();
    }
  });

  it("raw 不是普通对象 → E_PANEL_INPUT（无 field）；list 页面不能提交 form；停用 → E_PLUGIN_DISABLED", async () => {
    const h = makeHarness();
    try {
      const bad = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", ["not", "object"]);
      assert.equal(bad.code, "E_PANEL_INPUT");
      assert.equal(Object.hasOwn(bad, "field"), false);

      const wrongKind = await h.invoke("plugin:panelSubmit", "focus-timer", "focus", { title: "A" });
      assert.equal(wrongKind.code, "E_PANEL_UNKNOWN");

      h.state.running.delete("focus-timer");
      const disabled = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "A" });
      assert.equal(disabled.code, "E_PLUGIN_DISABLED");
      assert.equal(h.state.calls.length, 0);
    } finally {
      h.cleanup();
    }
  });

  it("插件返回 {ok:false} → E_PANEL_FAILED；命令通道失败码保留", async () => {
    const h = makeHarness();
    try {
      h.state.result = { ok: true, result: { ok: false, error: "达到 50 条未完成上限" } };
      const failed = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "A" });
      assert.equal(failed.ok, false);
      assert.equal(failed.code, "E_PANEL_FAILED");
      assert.equal(failed.error, "达到 50 条未完成上限");

      h.state.result = { ok: false, code: "E_COMMAND_FAILED" };
      const crashed = await h.invoke("plugin:panelSubmit", "focus-timer", "newtask", { title: "A" });
      assert.equal(crashed.ok, false);
      assert.equal(crashed.code, "E_COMMAND_FAILED");
      assert.equal(crashed.error, "插件命令执行失败");
    } finally {
      h.cleanup();
    }
  });
});

describe("plugin:panelAction", () => {
  it("happy path：payload 透传给已声明命令，结果归一化 message", async () => {
    const h = makeHarness();
    h.state.result = { ok: true, result: { ok: true, message: "已结束专注「写周报」" } };
    try {
      const r = await h.invoke("plugin:panelAction", "focus-timer", "focus", "finishFocus", { taskId: "t-1" });
      assert.deepEqual(r, { ok: true, message: "已结束专注「写周报」" });
      assert.deepEqual(h.state.calls, [{
        id: "focus-timer", command: "finishFocus", payload: { taskId: "t-1" },
      }]);

      const noPayload = await h.invoke("plugin:panelAction", "focus-timer", "focus", "finishFocus");
      assert.equal(noPayload.ok, true);
      assert.deepEqual(h.state.calls[1].payload, {}, "payload 缺省 {}");
    } finally {
      h.cleanup();
    }
  });

  it("未声明命令（含其他插件命令/非字符串/空）→ E_COMMAND_UNKNOWN，不调用 callCommand", async () => {
    const h = makeHarness();
    try {
      for (const command of ["notDeclared", "completeOtherPlugin", "", 7, null, "__proto__"]) {
        const r = await h.invoke("plugin:panelAction", "focus-timer", "focus", command, {});
        assert.equal(r.ok, false, `command=${String(command)} 应被拒`);
        assert.equal(r.code, "E_COMMAND_UNKNOWN");
      }
      // 已声明但运行时未注册（callCommand 自己报 E_COMMAND_UNKNOWN）也会映射成同一错误码。
      h.state.result = { ok: false, code: "E_COMMAND_UNKNOWN" };
      const unregistered = await h.invoke("plugin:panelAction", "focus-timer", "focus", "startFocus", {});
      assert.equal(unregistered.code, "E_COMMAND_UNKNOWN");
      assert.equal(h.state.calls.length, 1, "只有已声明命令才走到 callCommand");
    } finally {
      h.cleanup();
    }
  });

  it("panel 必须是 list（form/info/未知 → E_PANEL_UNKNOWN）；停用 → E_PLUGIN_DISABLED", async () => {
    const h = makeHarness();
    try {
      assert.equal((await h.invoke("plugin:panelAction", "focus-timer", "newtask", "startFocus", {})).code, "E_PANEL_UNKNOWN");
      assert.equal((await h.invoke("plugin:panelAction", "focus-timer", "about", "startFocus", {})).code, "E_PANEL_UNKNOWN");
      assert.equal((await h.invoke("plugin:panelAction", "focus-timer", "nope", "startFocus", {})).code, "E_PANEL_UNKNOWN");

      h.state.running.delete("focus-timer");
      assert.equal((await h.invoke("plugin:panelAction", "focus-timer", "focus", "startFocus", {})).code, "E_PLUGIN_DISABLED");
      assert.equal(h.state.calls.length, 0);
    } finally {
      h.cleanup();
    }
  });

  it("payload 非普通对象或 >2048 字节 → E_PAYLOAD_LIMIT；边界 2048 可过", async () => {
    const h = makeHarness();
    h.state.result = { ok: true, result: { ok: true, message: "ok" } };
    try {
      for (const bad of [[1, 2], "x", 1, true, null]) {
        const r = await h.invoke("plugin:panelAction", "focus-timer", "focus", "startFocus", bad);
        assert.equal(r.ok, false, `payload=${JSON.stringify(bad)} 应被拒`);
        assert.equal(r.code, "E_PAYLOAD_LIMIT");
      }
      const over = await h.invoke("plugin:panelAction", "focus-timer", "focus", "startFocus", { blob: "x".repeat(2038) });
      assert.equal(over.code, "E_PAYLOAD_LIMIT");
      assert.equal(h.state.calls.length, 0, "非法 payload 不能调插件命令");

      const exact = { blob: "x".repeat(2037) };
      assert.equal(Buffer.byteLength(JSON.stringify(exact), "utf8"), 2048);
      const ok = await h.invoke("plugin:panelAction", "focus-timer", "focus", "startFocus", exact);
      assert.equal(ok.ok, true);
      assert.deepEqual(h.state.calls[0].payload, exact);
    } finally {
      h.cleanup();
    }
  });

  it("插件 {ok:false} → E_PANEL_FAILED；命令通道错误码保留", async () => {
    const h = makeHarness();
    try {
      h.state.result = { ok: true, result: { ok: false, error: "找不到未完成的任务" } };
      const failed = await h.invoke("plugin:panelAction", "focus-timer", "focus", "completeFocusTask", { taskId: "nope" });
      assert.equal(failed.ok, false);
      assert.equal(failed.code, "E_PANEL_FAILED");
      assert.equal(failed.error, "找不到未完成的任务");

      h.state.result = { ok: false, code: "E_RESULT_LIMIT" };
      const big = await h.invoke("plugin:panelAction", "focus-timer", "focus", "finishFocus", {});
      assert.equal(big.ok, false);
      assert.equal(big.code, "E_RESULT_LIMIT");
      assert.equal(big.error, "插件返回的结果过大");
    } finally {
      h.cleanup();
    }
  });

  it("停用后再调用（同一面板）立即失败关闭", async () => {
    const h = makeHarness();
    h.state.result = { ok: true, result: { ok: true, items: [] } };
    try {
      assert.equal((await h.invoke("plugin:panelLoad", "focus-timer", "focus")).ok, true);
      h.state.running.delete("focus-timer");
      assert.equal((await h.invoke("plugin:panelLoad", "focus-timer", "focus")).code, "E_PLUGIN_DISABLED");
      assert.equal((await h.invoke("plugin:panelAction", "focus-timer", "focus", "finishFocus", {})).code, "E_PLUGIN_DISABLED");
    } finally {
      h.cleanup();
    }
  });
});
