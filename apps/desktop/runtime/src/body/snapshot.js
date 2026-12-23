// body/snapshot.js — B0.0 初始能力快照：由 host providers 现算（不是中心常量表，不读盘）。
"use strict";

const { HOST_PROVIDERS } = require("./providers/index.js");
const { CapabilityRegistry } = require("./registry.js");
const { listToolContracts } = require("../bot/tool-contracts.js");

/** 注册全部 host provider 的注册表；可继续 register content / plugin provider（B0.2 起）。 */
function createInitialBodyRegistry() {
  const registry = new CapabilityRegistry();
  for (const provider of HOST_PROVIDERS) registry.registerProvider(provider);
  return registry;
}

/**
 * B0.0 初始盘点快照：五个 host provider → BodyCapability[]。
 * 纯函数、无 I/O、可重复（每次返回新的深拷贝）；调用前整表校验，漏覆盖 / 字段非法会抛 BodyContractError。
 */
function buildInitialBodySnapshot() {
  // 初始快照只覆盖宿主原生工具（不含 M5.5 插件动态工具）；否则动态工具注册后，
  // 任何晚加载 buildInitialBodySnapshot 的模块（例如 policy.js）都会被全局表放大而校验失败。
  // 注意：surface 用的 createInitialBodyRegistry 仍接收后续 plugin provider，不锁死宿主工具集。
  const toolContracts = listToolContracts().filter((contract) => !contract.pluginId);
  const registry = new CapabilityRegistry({ toolContracts });
  for (const provider of HOST_PROVIDERS) registry.registerProvider(provider);
  return registry.assertValid().list();
}

/** host provider 的元信息（不含能力清单）；用于快照对照与后续 fingerprint。 */
function initialBodyProviders() {
  return HOST_PROVIDERS.map((p) => ({ id: p.id, kind: p.kind, ...(p.group ? { group: p.group } : {}) }));
}

module.exports = { createInitialBodyRegistry, buildInitialBodySnapshot, initialBodyProviders };
