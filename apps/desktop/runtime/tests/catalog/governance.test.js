"use strict";
// 能力治理护栏：把「新能力先登记、默认轻量、不重复入口」变成会自动变红的规则。
// 这些是策略测试，不替代真实行为门禁；违反时先改决策/ADR，再改这里的白名单。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../../../..");
const RUNTIME = path.join(ROOT, "apps/desktop/runtime/src");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const readSrc = (rel) => fs.readFileSync(path.join(RUNTIME, rel), "utf8");

// 非 core 但默认开启的能力是产品决策，不是代码便利。新增前必须在 ADR/产品决策登记，
// 并把 id 加到这里；否则测试失败。
const ALLOWED_DEFAULT_ON_FEATURES = new Set(["assistant.reminders"]);
const ALLOWED_DEFAULT_ON_PLUGINS = new Set(["weather-fx"]);
const EXPECTED_BUILTIN_TIERS = { telemetry: "core", "weather-fx": "default", "ai-companion": "opt-in" };
const LEGACY_FEATURE_MAP_COUNT = 32;

function builtinManifests() {
  const dir = path.join(ROOT, "plugins/builtin");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().map((name) => {
    const file = path.join(dir, name, "plugin.json");
    return { name, file, manifest: JSON.parse(fs.readFileSync(file, "utf8")) };
  });
}

function featureMapEntries() {
  const src = fs.readFileSync(path.join(RUNTIME, "renderer/feature-map.js"), "utf8");
  return [...src.matchAll(/\{\s*id:\s*"([^"]+)",\s*title:\s*"([^"]+)"/g)].map((m) => m[1]);
}

describe("能力治理：新能力必须登记", () => {
  it("宿主功能有完整元数据、唯一 id，core 恒开不可停用", () => {
    const { FEATURES } = require(path.join(RUNTIME, "catalog/features.js"));
    const ids = FEATURES.map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length, "能力目录有重复 id");
    for (const f of FEATURES) {
      assert.ok(f.id && f.name && f.description, `能力 ${f.id} 缺 id/name/description`);
      assert.ok(["core", "default", "opt-in", "experimental"].includes(f.tier), `能力 ${f.id} tier 非法`);
      assert.equal(typeof f.toggleable, "boolean", `能力 ${f.id} 必须声明 toggleable`);
      assert.equal(typeof f.defaultEnabled, "boolean", `能力 ${f.id} 必须声明 defaultEnabled`);
      if (f.tier === "core") {
        assert.equal(f.defaultEnabled, true, `core 能力 ${f.id} 必须默认开`);
        assert.equal(f.toggleable, false, `core 能力 ${f.id} 不能被用户停用`);
      }
    }
  });

  it("非 core 的默认开启功能必须已在白名单登记，否则自动红", () => {
    const { FEATURES } = require(path.join(RUNTIME, "catalog/features.js"));
    const shouldBeOff = FEATURES.filter((f) => f.tier !== "core" && f.defaultEnabled === true)
      .map((f) => f.id).sort();
    assert.deepEqual(shouldBeOff, [...ALLOWED_DEFAULT_ON_FEATURES].sort(),
      "新增默认开启功能：先在 ADR/产品决策里说明理由，再更新 ALLOWED_DEFAULT_ON_FEATURES");
  });

  it("内置插件必须显式声明 tier，默认开启的非 core 插件在白名单内", () => {
    for (const { name, manifest } of builtinManifests()) {
      assert.ok(manifest.tier, `内置插件 ${name} 必须显式声明 tier（不写缺省 core）`);
      assert.ok(["core", "default", "opt-in", "experimental"].includes(manifest.tier),
        `内置插件 ${name} tier 非法：${manifest.tier}`);
      if (EXPECTED_BUILTIN_TIERS[name]) {
        assert.equal(manifest.tier, EXPECTED_BUILTIN_TIERS[name],
          `内置插件 ${name} 的档位是有意决策，改它需同步 ADR 与测试`);
      }
      if (manifest.tier !== "core") {
        assert.equal(typeof manifest.defaultEnabled, "boolean",
          `内置可选插件 ${name} 必须显式声明 defaultEnabled`);
        if (manifest.defaultEnabled === true) {
          assert.ok(ALLOWED_DEFAULT_ON_PLUGINS.has(name),
            `内置插件 ${name} 默认开启需先更新 ALLOWED_DEFAULT_ON_PLUGINS 与 ADR`);
        }
      }
    }
  });

  it("面板二级页的功能映射必须登记在能力目录，且能力 id 不能凭空出现", () => {
    const { FEATURES } = require(path.join(RUNTIME, "catalog/features.js"));
    const byId = new Map(FEATURES.map((f) => [f.id, f]));
    const panel = readSrc("renderer/assistant.js");
    const mapped = [...panel.matchAll(/\[['"]([a-z][a-z0-9-]*)['"],\s*['"][^'"]+['"],\s*['"]([a-z0-9.]+)['"]\]/g)]
      .map((m) => ({ sub: m[1], feature: m[2] }));
    for (const m of mapped) {
      assert.ok(byId.has(m.feature), `面板二级页 ${m.sub} 引用了未登记的能力 ${m.feature}`);
      assert.notEqual(byId.get(m.feature).tier, "core", `core 能力 ${m.feature} 不应作为可隐藏页面`);
    }
    for (const f of FEATURES) {
      if (!f.panel) continue;
      assert.ok(mapped.some((m) => m.sub === f.panel.id && m.feature === f.id),
        `能力 ${f.id} 声明了面板页 ${f.panel.id}，但面板二级导航没有接上`);
      assert.ok(f.manage, `能力 ${f.id} 声明了面板页，必须给出去看看/管理入口 manage`);
    }
  });

  it("发现页必须能渲染能力目录的全部种类", () => {
    const { KIND_LABEL } = require(path.join(RUNTIME, "catalog/catalog.js"));
    const renderer = readSrc("renderer/panel-discover.js");
    for (const kind of Object.keys(KIND_LABEL)) {
      assert.ok(renderer.includes(`'${kind}'`), `发现页缺少能力种类 ${kind} 的渲染`);
    }
  });

  it("发现页的管理跳转都必须是功能地图允许的导航目标", () => {
    const mapSrc = readSrc("renderer/feature-map.js");
    const allowMatch = mapSrc.match(/const ALLOWED = new Set\(\[([^\]]+)\]\)/);
    assert.ok(allowMatch, "找不到功能地图 ALLOWED 跳转白名单");
    const allowed = new Set([...allowMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
    const { FEATURES } = require(path.join(RUNTIME, "catalog/features.js"));
    for (const f of FEATURES) {
      if (f.manage) assert.ok(allowed.has(f.manage), `功能 ${f.id} 的 manage=${f.manage} 不在功能地图 ALLOWED`);
    }
    const catalogSrc = readSrc("catalog/catalog.js");
    for (const m of catalogSrc.matchAll(/\bmanage:\s*"([^"]+)"/g)) {
      assert.ok(allowed.has(m[1]), `能力目录的 manage=${m[1]} 不在功能地图 ALLOWED`);
    }
  });

  it("旧功能地图冻结：新能力只登记能力目录，不再往 feature-map.js 加条目", () => {
    const entries = featureMapEntries();
    assert.equal(entries.length, LEGACY_FEATURE_MAP_COUNT,
      `feature-map.js 条目从 ${LEGACY_FEATURE_MAP_COUNT} 变成 ${entries.length}；新能力请进能力目录/发现页，不要再复制一份到旧地图`);
  });
});
