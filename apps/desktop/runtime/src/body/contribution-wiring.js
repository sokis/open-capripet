// body/contribution-wiring.js — M5.5 在 main.js 的接线（拆出以守 800 行上限）。
// 插件生命周期 = 动态工具契约 + Body provider 同步 + 该插件待审批/规则撤销；两者共用同一事件。
"use strict";
const { createContributionRegistry } = require("./contributions.js");

function createContributionLifecycle({ getChatHost, log = () => {} }) {
  let registry = null;

  function onLifecycle(id) {
    if (registry) {
      const synced = registry.sync();
      if (synced && synced.ok === false) log(`[m55] contribution sync failed: ${synced.error}`);
    }
    const host = typeof getChatHost === "function" ? getChatHost() : null;
    const approvals = host && host.bot && host.bot.approvals;
    if (approvals && typeof approvals.dropPlugin === "function") approvals.dropPlugin(id);
  }

  return {
    attach(manager, bodyRegistry) {
      registry = createContributionRegistry({ manager, bodyRegistry, log });
      const first = registry.sync();
      if (first && first.ok === false) log(`[m55] initial contribution sync failed: ${first.error}`);
      return registry;
    },
    sync: (opts) => (registry ? registry.sync(opts) : null),
    onLifecycle,
    get registry() { return registry; },
  };
}

module.exports = { createContributionLifecycle };
