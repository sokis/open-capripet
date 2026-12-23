"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const fallbackUrl = pathToFileURL(
  path.join(__dirname, "../../dist/vendor/renderer/pet-render-util.js"),
).href;
const uiPath = path.join(__dirname, "../../src/renderer/runtime/ui.js");

describe("PATCHABLE_FALLBACK 与 pet-spec 真源一致", () => {
  it("排序后与 vendor 的 ENV_BEHAVIOR_KEYS 完全相等", async () => {
    const { PATCHABLE_FALLBACK } = await import(fallbackUrl);
    const { ENV_BEHAVIOR_KEYS } = require("../../dist/vendor/pet-core.cjs");
    assert.ok(ENV_BEHAVIOR_KEYS, "vendor 应导出 ENV_BEHAVIOR_KEYS");
    const sortedFallback = [...PATCHABLE_FALLBACK].sort();
    const sortedCanonical = [...ENV_BEHAVIOR_KEYS].sort();
    assert.deepEqual(sortedFallback, sortedCanonical);
  });

  it("ui.js 不再内联第二份字面量白名单", () => {
    const source = fs.readFileSync(uiPath, "utf8");
    assert.doesNotMatch(source, /\[\s*["']idleTimeoutSec["']/);
  });
});
