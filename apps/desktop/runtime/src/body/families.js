// BodyCapability.tools → Companion Harness 的四个兼容工具族；null / 未声明工具只归 all。
"use strict";

const FAMILY_NAMES = Object.freeze(["pet", "memory", "workspace", "assistant"]);

function deriveToolFamilies(capabilities) {
  const out = Object.fromEntries(FAMILY_NAMES.map((family) => [family, []]));
  const seen = new Map();
  for (const cap of Array.isArray(capabilities) ? capabilities : []) {
    for (const tool of Array.isArray(cap && cap.tools) ? cap.tools : []) {
      const name = tool && tool.tool;
      const family = tool && tool.family;
      if (typeof name !== "string" || !name || !FAMILY_NAMES.includes(family)) continue;
      if (seen.has(name)) {
        if (seen.get(name) !== family) throw new Error(`工具族冲突：${name}`);
        continue;
      }
      seen.set(name, family);
      out[family].push(name);
    }
  }
  return out;
}

module.exports = { deriveToolFamilies, FAMILY_NAMES };
