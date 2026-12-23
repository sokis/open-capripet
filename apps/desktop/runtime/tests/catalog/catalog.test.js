"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCapabilityStore } = require("../../src/catalog/store.js");
const { featureEnabled, listFeatures } = require("../../src/catalog/features.js");
const { buildCatalog } = require("../../src/catalog/catalog.js");

describe("能力启用状态与默认档位", () => {
  it("没有覆盖时按声明：可选功能默认关闭，核心功能恒开", () => {
    assert.equal(featureEnabled(null, "pet.memory"), false);
    assert.equal(featureEnabled(null, "pet.stories"), false);
    assert.equal(featureEnabled(null, "assistant.rules"), false);
    assert.equal(featureEnabled(null, "assistant.todo"), true);
  });

  it("用户覆盖只对可停用功能生效，核心功能不可被覆盖成关闭", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cap-store-"));
    const file = path.join(dir, "capabilities.json");
    const store = createCapabilityStore({ file });
    assert.equal(store.set("pet.memory", true).ok, true);
    assert.equal(featureEnabled(store, "pet.memory"), true);
    assert.equal(store.set("pet.memory", false).ok, true);
    assert.equal(featureEnabled(store, "pet.memory"), false);
    store.set("assistant.todo", false);
    assert.equal(featureEnabled(store, "assistant.todo"), true, "core 功能必须恒开");
    store.set("assistant.rules", true);
    assert.equal(featureEnabled(store, "assistant.rules"), true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("损坏的状态文件安全回落到默认", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cap-store-bad-"));
    const file = path.join(dir, "capabilities.json");
    fs.writeFileSync(file, "{not json", "utf8");
    const store = createCapabilityStore({ file });
    assert.equal(featureEnabled(store, "pet.memory"), false);
    assert.equal(store.all().openai, undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("统一能力目录", () => {
  it("聚合功能/插件/内容，并区分可停用与不可停用", () => {
    const cat = buildCatalog({
      capabilityStore: null,
      plugins: [
        { id: "ai-companion", name: "AI 伙伴", builtin: true, tier: "opt-in", defaultEnabled: false, enabled: false, description: "对话" },
        { id: "telemetry", name: "遥测", builtin: true, enabled: true },
        { id: "weather-fx", name: "天气效果", builtin: true, tier: "default", defaultEnabled: true, enabled: true },
        { id: "demo-plugin", name: "演示", builtin: false, enabled: true, version: "1.0.0" },
      ],
      packs: [{ id: "capricorn", name: "摩羯", builtin: true, active: true, version: "1.0.0" }],
      skins: [{ id: "alt", name: "旧皮", active: false }],
      envs: [{ id: "focus", name: "专注", disabled: false, active: true, priority: 1 }],
      extensions: [{ id: "companion-dlc", name: "日常陪伴", builtin: true, enabled: false }],
    });
    const byKind = (k) => cat.entries.filter((e) => e.kind === k);
    assert.ok(byKind("feature").length >= 8);
    assert.equal(byKind("plugin").length, 4, "插件全部进入目录");
    const ai = cat.entries.find((e) => e.id === "ai-companion");
    assert.equal(ai.enabled, false);
    assert.equal(ai.toggleable, true, "内置可选插件可停用");
    const tel = cat.entries.find((e) => e.id === "telemetry");
    assert.equal(tel.toggleable, false, "内置核心插件不可停用");
    assert.equal(tel.frozen, true);
    assert.equal(cat.entries.find((e) => e.id === "demo-plugin").toggleable, true);
    assert.equal(byKind("dlc").length, 1);
    assert.equal(byKind("pack")[0].enabled, true);
    assert.equal(byKind("skin")[0].toggleable, false);
    assert.equal(byKind("env")[0].manage, "advanced");
    assert.equal(cat.counts.plugin, 4);
  });

  it("可选功能与停用后的插件都不丢目录条目，只是 enabled 变化", () => {
    const before = buildCatalog({
      capabilityStore: null,
      plugins: [{ id: "ai-companion", name: "AI 伙伴", builtin: true, tier: "opt-in", defaultEnabled: false, enabled: false }],
    });
    assert.equal(before.entries.find((e) => e.id === "ai-companion").enabled, false);
    const features = listFeatures(null);
    assert.equal(features.find((f) => f.id === "pet.memory").enabled, false);
    assert.equal(features.find((f) => f.id === "assistant.todo").enabled, true);
  });
});

describe("默认轻量档迁移", () => {
  const { migrateLegacyUsage } = require("../../src/catalog/migrate.js");
  it("只保留有使用痕迹的能力，且不覆盖显式选择", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cap-migrate-"));
    const userData = path.join(dir, "ud");
    fs.mkdirSync(path.join(userData, "agent"), { recursive: true });
    fs.writeFileSync(path.join(userData, "agent", "ai.json"), JSON.stringify({ version: 2, provider: "deepseek" }));
    const store = createCapabilityStore({ file: path.join(dir, "capabilities.json") });
    store.set("pet.memory", false);
    const out = migrateLegacyUsage({ store, userData, fs, path });
    assert.deepEqual(out.migrated.sort(), ["ai-companion"]);
    assert.equal(store.get("ai-companion"), true);
    assert.equal(store.get("assistant.rules"), undefined);
    // 显式关闭过的功能不能被迁移重新打开。
    fs.mkdirSync(path.join(userData, "assistant"), { recursive: true });
    fs.writeFileSync(path.join(userData, "assistant", "rules.json"), JSON.stringify({ rules: [{ id: "r1" }] }));
    store.set("assistant.rules", false);
    migrateLegacyUsage({ store, userData, fs, path });
    assert.equal(store.get("assistant.rules"), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
