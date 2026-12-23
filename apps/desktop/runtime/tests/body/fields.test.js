"use strict";
// BODY_FIELDS 字段注册表 + capability.read 的引用约束（Body Contract §3.1 不变量 1 / §3.2）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { BODY_FIELDS, BODY_FIELD_LEVELS, bodyFieldLevel } = require("@xpet/contracts/body");
const { buildInitialBodySnapshot } = require("../../src/body/index.js");

// §3.2 表里的 30 个字段（digest 17 / detail 8 / internal 5；B1 第一波新增 settings，B1 第三波新增 pack / env）。
const EXPECTED = {
  digest: [
    "state", "stateForMs", "action", "drives", "warmth", "emotion", "scene", "weather",
    "attention", "extensions", "story", "settings", "pending", "threads", "actionCatalog", "pack", "env",
  ],
  detail: ["states", "actions", "pos", "size", "display", "cursor", "driving", "lastInteract"],
  internal: ["at", "ageMs", "bootId", "capabilityFingerprint", "v"],
};

const snapshot = buildInitialBodySnapshot();

function readFields(cap, bucket) {
  return (cap.read && Array.isArray(cap.read[bucket]) && cap.read[bucket]) || [];
}

describe("BODY_FIELDS 字段注册表", () => {
  it("覆盖 §3.2 全部字段，且三级计数正确（digest 17 / detail 8 / internal 5）", () => {
    const all = Object.keys(BODY_FIELDS).sort();
    assert.deepEqual(all, Object.values(EXPECTED).flat().sort());
    assert.equal(all.length, 30);
    const byLevel = {};
    for (const name of all) {
      const spec = BODY_FIELDS[name];
      assert.ok(BODY_FIELD_LEVELS.includes(spec.level), `${name} 的 level 非法：${spec.level}`);
      assert.equal(typeof spec.shape, "string");
      assert.ok(spec.shape.trim().length > 0, `${name}.shape 必填`);
      assert.equal(typeof spec.source, "string");
      assert.ok(spec.source.trim().length > 0, `${name}.source 必填`);
      (byLevel[spec.level] ||= []).push(name);
    }
    for (const level of BODY_FIELD_LEVELS) {
      assert.deepEqual((byLevel[level] || []).sort(), EXPECTED[level].slice().sort(), `${level} 级字段`);
      assert.equal((byLevel[level] || []).length, EXPECTED[level].length, `${level} 数量`);
    }
  });

  it("drives 没有 overstim 字段；story 不带 line（§3.2 的坑）", () => {
    assert.equal("overstim" in BODY_FIELDS, false);
    assert.equal("line" in BODY_FIELDS, false);
    assert.ok(BODY_FIELDS.drives.shape.includes("annoyed"));
    assert.ok(BODY_FIELDS.drives.source.includes("overstimSnapshot"));
  });

  it("B1 第一波：settings digest 形状与 pending.pluginTasks 已登记", () => {
    assert.equal(BODY_FIELDS.settings.level, "digest");
    assert.equal(BODY_FIELDS.settings.shape, "{quiet,tempoPreset,autoScene,frontmostApp,notifications}");
    assert.match(BODY_FIELDS.settings.source, /settings/);
    assert.match(BODY_FIELDS.settings.source, /brief/);
    assert.equal(BODY_FIELDS.pending.level, "digest");
    assert.match(BODY_FIELDS.pending.shape, /pluginTasks/);
    assert.match(BODY_FIELDS.pending.shape, /cards/);
  });

  it("B1 第三波：pack / env 是 digest 字段，形状与来源写明（缺 host → null）", () => {
    assert.equal(BODY_FIELDS.pack.level, "digest");
    assert.equal(BODY_FIELDS.pack.shape, "{id,name,skin,language} | null");
    assert.match(BODY_FIELDS.pack.source, /packHost\.info/);
    assert.match(BODY_FIELDS.pack.source, /null/);
    assert.equal(BODY_FIELDS.env.level, "digest");
    assert.equal(BODY_FIELDS.env.shape, "{active:[{id,name}],manual,disabled} | null");
    assert.match(BODY_FIELDS.env.source, /packHost\.info/);
    assert.match(BODY_FIELDS.env.source, /activeEnvIds/);
    assert.match(BODY_FIELDS.env.source, /null/);
    // 计数：digest 17 / detail 8 / internal 5 = 30。
    const levels = { digest: 0, detail: 0, internal: 0 };
    for (const spec of Object.values(BODY_FIELDS)) levels[spec.level] += 1;
    assert.deepEqual(levels, { digest: 17, detail: 8, internal: 5 });
  });

  it("bodyFieldLevel 是只读查表：已知字段给级别，未知字段给 null", () => {
    for (const level of BODY_FIELD_LEVELS) {
      for (const name of EXPECTED[level]) assert.equal(bodyFieldLevel(name), level, name);
    }
    assert.equal(bodyFieldLevel("nope"), null);
    assert.equal(bodyFieldLevel("toString"), null);
  });
});

describe("capability.read 只引用 BODY_FIELDS（级别约束）", () => {
  it("digest 只用 digest 级，detail 只用 detail 级，internal 永不进 read", () => {
    for (const cap of snapshot) {
      if (cap.read === undefined) continue;
      assert.deepEqual(Object.keys(cap.read).sort(), Object.keys(cap.read).sort().filter((k) => k === "digest" || k === "detail"), `${cap.id}: read 只允许 digest / detail`);
      for (const bucket of ["digest", "detail"]) {
        const list = readFields(cap, bucket);
        assert.equal(new Set(list).size, list.length, `${cap.id}: read.${bucket} 不应重复引用字段`);
        for (const name of list) {
          const spec = BODY_FIELDS[name];
          assert.ok(spec, `${cap.id}: read.${bucket} 引用了未注册字段 ${name}`);
          if (bucket === "digest") {
            assert.equal(spec.level, "digest", `${cap.id}: read.digest 只能引用 digest 级（${name} 是 ${spec.level}）`);
          } else {
            assert.equal(spec.level, "detail", `${cap.id}: read.detail 只能引用 detail 级（${name} 是 ${spec.level}）`);
          }
        }
      }
    }
  });

  it("§3.2 的 digest 与 detail 字段都有 capability 引用；internal 字段只给 host", () => {
    const referenced = { digest: new Set(), detail: new Set() };
    for (const cap of snapshot) {
      for (const bucket of ["digest", "detail"]) {
        for (const name of readFields(cap, bucket)) referenced[bucket].add(name);
      }
    }
    assert.deepEqual([...referenced.digest].sort(), EXPECTED.digest.slice().sort());
    assert.deepEqual([...referenced.detail].sort(), EXPECTED.detail.slice().sort());
    for (const name of EXPECTED.internal) {
      assert.equal(referenced.digest.has(name), false, `internal 字段 ${name} 不得进 read.digest`);
      assert.equal(referenced.detail.has(name), false, `internal 字段 ${name} 不得进 read.detail`);
    }
  });

  it("当前快照的 detail 全部落在 detail 级，没有把 digest 字段塞进 detail", () => {
    for (const cap of snapshot) {
      for (const name of readFields(cap, "detail")) {
        assert.equal(BODY_FIELDS[name].level, "detail", `${cap.id}: ${name}`);
      }
    }
  });
});
