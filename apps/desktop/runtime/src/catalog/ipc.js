// catalog/ipc.js — 能力目录的 IPC 接线（从 ipc/index.js 拆出，避免主 IPC 文件膨胀）。
// 只读目录 + 统一启停；插件、内容、宿主功能仍走各自真实入口/存储。
"use strict";
const { buildCatalog } = require("./catalog.js");
const { featureEnabled, featureMeta } = require("./features.js");
const runtime = require("./runtime.js");

function registerCatalogIpc({ ipcMain, deps }) {
  const capStore = () => deps.capabilityStore
    || (deps.pluginManager && deps.pluginManager.capabilityStore)
    || runtime.getStore();
  const featureOn = (id) => featureEnabled(capStore(), id);

  ipcMain.handle("capabilities:list", () => {
    const ph = deps.packHost;
    const pm = deps.pluginManager;
    return {
      ok: true,
      ...buildCatalog({
        capabilityStore: capStore(),
        plugins: pm ? pm.list() : [],
        packs: ph ? ph.listPacks() : [],
        skins: ph ? ph.listSkins() : [],
        envs: ph ? ph.listEnvs() : [],
        extensions: ph && ph.extensionList ? ph.extensionList() : [],
      }),
    };
  });

  ipcMain.handle("capabilities:setEnabled", async (_e, id, enabled) => {
    if (typeof id !== "string" || typeof enabled !== "boolean") return { ok: false, error: "bad-args" };
    const feature = featureMeta(id);
    if (feature) {
      if (!feature.toggleable) return { ok: false, error: "核心能力不可停用" };
      const store = capStore();
      if (!store) return { ok: false, error: "capability-store-unavailable" };
      const r = store.set(id, enabled);
      if (!r.ok) return r;
      if (typeof deps.pushToPanel === "function") deps.pushToPanel("capabilities:changed", { id, enabled });
      return { ok: true, id, enabled };
    }
    if (deps.pluginManager) {
      const plugin = deps.pluginManager.list().find((p) => p.id === id);
      if (plugin) return deps.pluginManager.setEnabled(id, enabled);
    }
    if (deps.packHost && typeof deps.packHost.extensionList === "function") {
      const ext = deps.packHost.extensionList().find((x) => x.id === id);
      if (ext) return deps.packHost.setExtensionEnabled(id, enabled);
    }
    return { ok: false, error: "unknown-capability" };
  });

  return { featureOn, capStore };
}

module.exports = { registerCatalogIpc };
