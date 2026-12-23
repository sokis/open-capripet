// body/providers/define.js — provider 记录的极小构造器（只打 provider 身份与默认 group，不藏能力清单）。
"use strict";

/**
 * 把一个 provider 的 capabilities 列表包装成 host provider 记录：
 *   { provider: { id, kind, group }, capabilities: [{ ...cap, group, provider }] }
 * 能力声明与 provider 同处；这里只补 provider 身份与默认 group（cap.group 可覆盖）。
 */
function defineProvider(meta, capabilities) {
  const provider = { id: meta.id, kind: meta.kind || "host", group: meta.group };
  const list = capabilities.map((cap) => ({
    group: provider.group,
    ...cap,
    provider: { kind: provider.kind, id: provider.id },
  }));
  return { provider, capabilities: list };
}

/** BodyTool 构造：显式写出 kind 与 family（family 必须与 TOOL_FAMILIES 等价；null = all-only）。 */
function tool(toolName, kind, family, extra) {
  return { tool: toolName, kind, family, ...(extra || {}) };
}

module.exports = { defineProvider, tool };
