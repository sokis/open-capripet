// extension-switch.js — 资料片启停（PackHost mixin）。
//
// 这条路径以前是「先写 store、再去刷新，失败就算了」：渲染器没就绪时 store 说启用了、
// 画面还是旧的，重启后再去加载一个坏扩展，用户只能看到「开了但没效果」。
// 现在事务化：先快照，失败（加载抛错或渲染器没就绪）就把 store 与派生态一起退回切换前。
// 回滚失败也不抛——宁可留旧的可用状态，也不要半吊子。
"use strict";

const { coreRef } = require("./constants");

/** 门禁专用的一次性失败注入：让下一次 reloadRenderer 直接失败。生产路径永不设置。 */
function failNextReloadOnce() {
  this.failNextReload = false;
}

module.exports = {
  failNextReload: false,

  /**
   * 启用/停用资料片（事务化）。返回 { ok, error?, rolledBack?, extensions }。
   * 失败原因分两类：refreshExtensions 抛错（坏扩展/合并失败），或渲染器没在
   * READY_TIMEOUT_MS 内就绪（reloadRenderer 返回 false）——两者都必须回滚。
   */
  async setExtensionEnabled(id, enabled) {
    if (!this.extensionStoreFile) return { ok: false, error: "extensions-disabled" };
    const prevEnabled = this.extensionStore().enabled.slice();
    const prevBundle = this.bundle;
    coreRef.value.setExtensionEnabled(this.extensionStoreFile, id, enabled);
    let failure = "switch-failed";
    try {
      const r = await this.refreshExtensions();
      if (r.ok) return { ok: true, extensions: this.extensionList() };
      failure = "renderer-not-ready";
    } catch (error) {
      failure = error && error.message ? error.message : "switch-failed";
    }
    // 回滚：store 先退，再把派生态（manifest/config/targets/extensions）从旧 bundle 重建。
    // 只有 store 与派生态都确实回到切换前才报 rolledBack:true；回滚自身失败不谎报（B1 审计）。
    let storeRolledBack = false;
    let bundleRolledBack = true;
    try {
      coreRef.value.setExtensionEnabled(this.extensionStoreFile, id, !enabled);
      storeRolledBack = this.extensionStore().enabled.includes(id) === prevEnabled.includes(id);
    } catch { storeRolledBack = false; }
    if (prevBundle) {
      try {
        this.install(prevBundle, { notify: false });
        this.emitConfig();
        bundleRolledBack = (await this.reloadRenderer()) === true;
      } catch (error) {
        bundleRolledBack = false;
        this.log(`[ext] ${id} 回滚安装失败：${error.message}`);
      }
    }
    const stillOn = this.extensionStore().enabled.includes(id);
    const rolledBack = storeRolledBack && bundleRolledBack;
    this.log(`[ext] ${id} ${enabled ? "启用" : "停用"}失败${rolledBack ? "已回滚" : "，回滚未完成"}（${failure}）；store=${stillOn ? "on" : "off"}`);
    if (rolledBack) {
      return { ok: false, error: failure, extensions: this.extensionList(), rolledBack: true };
    }
    return {
      ok: false, error: `${failure} (rollback-failed)`,
      extensions: this.extensionList(), rolledBack: false,
    };
  },

  /** 门禁：注入下一次 reload 失败（一次性）。 */
  failNextReloadOnce,
};
