// plugin-host/ipc.js — 插件中心 IPC（从 ipc/index.js 迁出，行为不变）+ W2 list/form 面板通道。
// 只做通道接线：状态一律走注入的 deps.pluginManager 与宿主依赖，不持有运行时状态。
"use strict";

const {
  declaredCommandIds,
  normalizeActionPayload,
  normalizeCommandResult,
  normalizeListResult,
  panelFailure,
  validatePanelValues,
} = require("./panel-data.js");

/**
 * 注册插件中心全部 IPC。
 * @param {object} args
 * @param {object} args.deps 运行时 deps（pluginManager、findExample、CAPABILITY_CATALOG、listExamples、scaffoldPlugin、packPlugin）
 * @param {object} args.ipcMain
 * @param {object} args.app
 * @param {object} args.path
 * @param {object} args.fs
 * @param {object} args.shell
 * @param {object} args.clipboard
 * @param {Function} args.showOpenDialog
 * @param {Function} args.showSaveDialog
 * @param {Function} args.showMessageBox
 */
function registerPluginIpc({
  deps, ipcMain, app, path, fs, shell, clipboard,
  showOpenDialog, showSaveDialog, showMessageBox,
}) {
  const pluginDirOf = (id) => {
    if (!deps.pluginManager) return null;
    const p = deps.pluginManager.list().find((x) => x.id === id);
    return p ? p.dir : null;
  };
  const manager = () => deps.pluginManager;

  ipcMain.handle("plugin:list", () =>
    manager() ? { ok: true, plugins: manager().list() } : { ok: false, error: "插件系统未就绪" });

  // W3 统一贡献索引：只读视图（7 类条目 / 按来源与运行态 / 过滤 / 无敏感字段）。
  // filter 非对象当 {}；manager 或 contributionIndex 缺失 → E_PLUGIN_INDEX；其余直接返回 builder 结果。
  ipcMain.handle("plugin:contributions", (_e, filter) => {
    const mgr = manager();
    if (!mgr || typeof mgr.contributionIndex !== "function") {
      return { ok: false, error: "E_PLUGIN_INDEX" };
    }
    try {
      return mgr.contributionIndex(filter && typeof filter === "object" ? filter : {});
    } catch {
      return { ok: false, error: "E_PLUGIN_INDEX" };
    }
  });

  ipcMain.handle("plugin:install", async () => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    const r = await showOpenDialog({
      properties: ["openFile", "openDirectory"],
      filters: [{ name: "插件包", extensions: ["petplugin"] }],
      title: "安装插件",
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    try {
      const installed = await manager().install(r.filePaths[0]);
      return { ok: true, id: installed.id, message: `已安装「${installed.name}」，点「启用」开始使用` };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  });

  ipcMain.handle("plugin:loadDev", async () => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    const r = await showOpenDialog({ properties: ["openDirectory"], title: "选择插件目录" });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const loaded = await manager().loadDev(r.filePaths[0]);
    return loaded.ok ? { ok: true, message: "已进入开发模式，改代码保存会自动重载" } : { ok: false, error: loaded.error };
  });

  ipcMain.handle("plugin:new", async (_e, templateArg) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    const templates = ["hello", "reminder", "notes", "events", "panel"];
    let template = templates.includes(templateArg) ? templateArg : null;
    if (!template) {
      const pick = await showMessageBox({
        type: "question",
        buttons: ["基础示例", "提醒示例", "小纸条示例", "事件联动示例", "面板示例", "取消"],
        defaultId: 0,
        cancelId: 5,
        message: "你想做什么？",
        detail: "基础：托盘 + 气泡；提醒：加定时器；小纸条：加存储；事件联动：广播/订阅 plugin.* 事件；面板：list + form 两个页面，用命令读写清单。生成后都能直接改。",
      });
      if (pick.response === 5) return { ok: false, canceled: true };
      template = templates[pick.response] || "hello";
    }
    const r = await showOpenDialog({
      properties: ["openDirectory", "createDirectory"],
      title: "选择空文件夹用于新建插件（可在对话框里新建）",
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    try {
      const created = deps.scaffoldPlugin(r.filePaths[0], { template });
      const loaded = await manager().loadDev(created.dir);
      if (!loaded.ok) return { ok: false, error: loaded.error };
      return { ok: true, id: created.id, dir: created.dir, message: "已创建并进入开发模式" };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  });

  ipcMain.handle("plugin:catalog", () => ({
    ok: true,
    capabilities: deps.CAPABILITY_CATALOG,
    examples: deps.listExamples(),
  }));

  ipcMain.handle("plugin:installExample", async (_e, id) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    const example = deps.findExample(id);
    if (!example) return { ok: false, error: `找不到示例：${id}` };
    try {
      const installed = await manager().install(example.dir);
      return { ok: true, id: installed.id, message: `已安装示例「${installed.name}」，点「启用」开始玩` };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  });

  ipcMain.handle("plugin:copyExample", async (_e, id) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    const example = deps.findExample(id);
    if (!example) return { ok: false, error: `找不到示例：${id}` };
    const r = await showOpenDialog({
      properties: ["openDirectory", "createDirectory"],
      title: `复制示例「${example.name}」到空文件夹`,
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const target = r.filePaths[0];
    try {
      if (fs.existsSync(target) && fs.readdirSync(target).length) {
        return { ok: false, error: "目标文件夹非空，请换一个空文件夹" };
      }
      fs.mkdirSync(target, { recursive: true });
      fs.cpSync(example.dir, target, { recursive: true });
      const loaded = await manager().loadDev(target);
      if (!loaded.ok) return { ok: false, error: loaded.error };
      return { ok: true, dir: target, message: "已复制并进入开发模式，改完保存自动重载" };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  });

  ipcMain.handle("plugin:openExample", async (_e, id) => {
    const example = deps.findExample(id);
    if (!example) return { ok: false, error: `找不到示例：${id}` };
    await shell.openPath(example.dir);
    return { ok: true };
  });

  ipcMain.handle("plugin:tasks", () =>
    manager() ? { ok: true, tasks: manager().listTasks() } : { ok: false, error: "插件系统未就绪" });

  ipcMain.handle("plugin:taskDone", (_e, id) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    return manager().completeTask(id)
      ? { ok: true, message: "任务已完成" }
      : { ok: false, error: "任务不存在或已完成" };
  });

  ipcMain.handle("plugin:taskFail", (_e, id) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    return manager().failTask(id)
      ? { ok: true, message: "任务已标记失败" }
      : { ok: false, error: "任务不存在或已完成" };
  });

  ipcMain.handle("plugin:setSetting", (_e, id, key, value) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    if (typeof id !== "string" || typeof key !== "string") {
      return { ok: false, error: "参数不合法", code: "E_PLUGIN_SETTINGS" };
    }
    return manager().setSetting(id, key, value);
  });

  ipcMain.handle("plugin:openInbox", async () => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    await shell.openPath(manager().devInbox);
    return { ok: true };
  });

  ipcMain.handle("plugin:copyPrompt", () => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    const capabilities = deps.CAPABILITY_CATALOG
      .map((cap) => `- ${cap.label}（${cap.permission}）：${cap.summary}`)
      .join("\n");
    const prompt = [
      "请先读 docs/plugins/authoring.md 与 docs/plugins/walkthrough.md 的工作流，帮我写一个小羯插件。",
      "",
      "可用能力：",
      capabilities,
      "",
      `开发收件箱：${manager().devInbox}`,
      "要求：",
      "1. 先读 docs/plugins/authoring.md，只使用上面列出的能力；",
      "2. 插件目录写成 plugins-dev/<id>/（id 用小写字母/数字/连字符），包含 plugin.json 与 main.js；",
      "3. 先写到 .staging-<id> 再 rename，避免应用加载到半成品；",
      "4. 写完运行 pnpm plugin:check <目录>，失败就修到 PASS；",
      "5. 不要使用 require/process/DOM/网络；权限按最小集声明；",
      "6. 需要页面/表单时用清单 panel 的 list/form（见 docs/plugins/authoring.md 与 docs/plugins/walkthrough.md），不要写 HTML。",
    ].join("\n");
    clipboard.writeText(prompt);
    return { ok: true, message: "提示词已复制，粘贴给任意 AI 编程助手即可" };
  });

  ipcMain.handle("plugin:export", async (_e, id) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    const dir = pluginDirOf(id);
    const p = manager().list().find((x) => x.id === id);
    if (!dir || !p) return { ok: false, error: "找不到插件目录" };
    if (p.builtin) return { ok: false, error: "内置插件不可导出" };
    const r = await showSaveDialog({
      title: "导出插件包",
      defaultPath: `${p.id}-${p.version}.petplugin`,
      filters: [{ name: "插件包", extensions: ["petplugin"] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    try {
      const packed = deps.packPlugin(dir, r.filePath);
      return { ok: true, path: packed.out, message: `已导出 ${packed.files} 个文件` };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  });

  ipcMain.handle("plugin:uninstall", async (_e, id) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    try {
      await manager().uninstall(id);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle("plugin:setEnabled", async (_e, id, enabled) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    return manager().setEnabled(id, !!enabled);
  });

  ipcMain.handle("plugin:reload", async (_e, id) => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    return manager().reloadPlugin(id);
  });

  ipcMain.handle("plugin:openDir", async (_e, id) => {
    const dir = id ? pluginDirOf(id) : (manager() && manager().root);
    if (!dir) return { ok: false, error: "找不到插件目录" };
    await shell.openPath(dir);
    return { ok: true };
  });

  ipcMain.handle("plugin:logs", (_e, id) => {
    const userData = app.getPath("userData");
    const file = path.join(userData, "plugin-logs", `${id}.log`);
    try {
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-80);
      return { ok: true, lines: lines.join("\n") };
    } catch {
      return { ok: true, lines: "（还没有日志）" };
    }
  });

  ipcMain.handle("plugin:refresh", async () => {
    if (!manager()) return { ok: false, error: "插件系统未就绪" };
    await manager().reload();
    return { ok: true, message: "插件列表已刷新" };
  });

  // ---------- W2 面板：list / form（契约 §2） ----------
  // 面板是「一次性动作输入 / 只读列表」，不走 plugin-settings.json；每次调用都重新校验
  // 启用状态、页面类型与命令声明，命令本体仍走 pluginManager.callCommand（8KB/16KB/100ms）。
  const panelContext = (pluginId, panelId, kind) => {
    const mgr = manager();
    if (!mgr) return panelFailure("E_PLUGIN_NOT_FOUND", { error: "插件系统未就绪" });
    if (typeof pluginId !== "string" || !pluginId) return panelFailure("E_PLUGIN_NOT_FOUND");
    const plugin = mgr.list().find((p) => p.id === pluginId);
    if (!plugin) return panelFailure("E_PLUGIN_NOT_FOUND");
    if (!mgr.isRunning(pluginId)) return panelFailure("E_PLUGIN_DISABLED");
    const panels = Array.isArray(plugin.panel) ? plugin.panel : [];
    const panel = panels.find((p) => p && p.id === panelId && p.kind === kind);
    if (!panel) return panelFailure("E_PANEL_UNKNOWN");
    return {
      ok: true,
      mgr,
      plugin,
      panel,
      commandIds: declaredCommandIds(plugin.contributions),
    };
  };

  const callPanelCommand = (mgr, pluginId, command, payload) => {
    const out = mgr.callCommand(pluginId, command, payload);
    if (out && out.ok) return { ok: true, result: out.result };
    return panelFailure((out && out.code) || "E_COMMAND_FAILED");
  };

  // list 读取：调用 panel.command（入参 {} → 插件收到 "{}"），归一化 summary/empty/items/actions。
  ipcMain.handle("plugin:panelLoad", (_e, pluginId, panelId) => {
    const ctx = panelContext(pluginId, panelId, "list");
    if (!ctx.ok) return ctx;
    if (!ctx.commandIds.includes(ctx.panel.command)) return panelFailure("E_COMMAND_UNKNOWN");
    const called = callPanelCommand(ctx.mgr, pluginId, ctx.panel.command, {});
    if (!called.ok) return called;
    const norm = normalizeListResult(called.result, ctx.commandIds);
    if (!norm.ok) return panelFailure(norm.code, { error: norm.error });
    return { ok: true, panel: norm.panel };
  });

  // form 提交：先按 manifest fields 清洗/校验（错误带 field），再走 panel.command；不落盘。
  ipcMain.handle("plugin:panelSubmit", (_e, pluginId, panelId, rawValues) => {
    const ctx = panelContext(pluginId, panelId, "form");
    if (!ctx.ok) return ctx;
    const checked = validatePanelValues(ctx.panel.fields, rawValues);
    if (!checked.ok) {
      return panelFailure("E_PANEL_INPUT", { error: checked.error, field: checked.field });
    }
    if (!ctx.commandIds.includes(ctx.panel.command)) return panelFailure("E_COMMAND_UNKNOWN");
    const called = callPanelCommand(ctx.mgr, pluginId, ctx.panel.command, checked.values);
    if (!called.ok) return called;
    const norm = normalizeCommandResult(called.result);
    if (!norm.ok) return panelFailure("E_PANEL_FAILED", { error: norm.error });
    return { ok: true, message: norm.message };
  });

  // list 行操作：panel 必须是 list 页；command 必须已声明（防越权调用未声明命令）；
  // payload 必须普通对象且 JSON ≤ 2048 字节；结果归一化同 form。
  ipcMain.handle("plugin:panelAction", (_e, pluginId, panelId, command, rawPayload) => {
    const ctx = panelContext(pluginId, panelId, "list");
    if (!ctx.ok) return ctx;
    if (typeof command !== "string" || !command || !ctx.commandIds.includes(command)) {
      return panelFailure("E_COMMAND_UNKNOWN");
    }
    const payload = normalizeActionPayload(rawPayload);
    if (!payload.ok) return payload;
    const called = callPanelCommand(ctx.mgr, pluginId, command, payload.payload);
    if (!called.ok) return called;
    const norm = normalizeCommandResult(called.result);
    if (!norm.ok) return panelFailure("E_PANEL_FAILED", { error: norm.error });
    return { ok: true, message: norm.message };
  });
}

module.exports = { registerPluginIpc };
