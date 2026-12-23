"use strict";
// 初始能力快照：从 provider 现算、可重复、无随机 / 时间戳；同一份输入每次得到同样结果。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const contracts = require("@xpet/contracts");
const bodyContracts = require("@xpet/contracts/body");
const body = require("../../src/body/index.js");

describe("初始 BodyCapability 快照可重复", () => {
  it("buildInitialBodySnapshot() 两次调用 deepEqual 且 JSON 字节一致", () => {
    const a = body.buildInitialBodySnapshot();
    const b = body.buildInitialBodySnapshot();
    assert.deepEqual(a, b);
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.ok(a.length > 0);
  });

  it("每次返回新的深拷贝：改一次结果不影响下一次", () => {
    const a = body.buildInitialBodySnapshot();
    const before = JSON.stringify(a);
    a[0].label = "MUTATED";
    a[0].tools[0].kind = "read";
    a.push({ id: "fake" });
    const b = body.buildInitialBodySnapshot();
    assert.equal(JSON.stringify(b), before);
    assert.ok(b[0].label && b[0].label !== "MUTATED");
  });

  it("从空注册表逐个 addProvider 再 snapshot，与 buildInitialBodySnapshot 完全一致", () => {
    const registry = new body.CapabilityRegistry();
    for (const provider of body.HOST_PROVIDERS) registry.addProvider(provider);
    const snap = registry.snapshot();
    assert.deepEqual(snap.capabilities, body.buildInitialBodySnapshot());
    assert.equal(snap.generation, registry.generation);
    assert.deepEqual(snap.providers, body.initialBodyProviders());
  });

  it("快照是可 JSON 序列化的纯数据（无函数 / 时间戳 / 随机字段）", () => {
    const snap = body.buildInitialBodySnapshot();
    const round = JSON.parse(JSON.stringify(snap));
    assert.deepEqual(round, snap);
    for (const cap of snap) {
      for (const value of Object.values(cap)) assert.notEqual(typeof value, "function");
      assert.equal("generatedAt" in cap, false);
      assert.equal("timestamp" in cap, false);
    }
  });
});

describe("host providers：五个域、顺序固定", () => {
  it("provider 元数据固定顺序 host.pet → host.assistant → host.memory → host.workspace → host.platform", () => {
    const a = body.initialBodyProviders();
    const b = body.initialBodyProviders();
    assert.deepEqual(a, b);
    assert.deepEqual(a.map((p) => p.id), [
      "host.pet", "host.assistant", "host.memory", "host.workspace", "host.platform",
    ]);
    assert.deepEqual(a.map((p) => p.group), ["pet", "assistant", "memory", "workspace", "platform"]);
    assert.ok(a.every((p) => p.kind === "host"));
  });

  it("每个 provider 至少产出一条 capability；快照按 provider 分组计数固定", () => {
    const snap = body.buildInitialBodySnapshot();
    const byProvider = {};
    for (const cap of snap) byProvider[cap.provider.id] = (byProvider[cap.provider.id] || 0) + 1;
    assert.deepEqual(byProvider, {
      "host.pet": 22,
      "host.assistant": 13,
      "host.memory": 3,
      "host.workspace": 3,
      "host.platform": 17,
    });
    for (const count of Object.values(byProvider)) assert.ok(count > 0);
  });
});

describe("contracts 出口一致", () => {
  it("@xpet/contracts 的 index 与 /body 子路径导出同一份 BODY_FIELDS / BODY_GROUPS", () => {
    assert.equal(contracts.BODY_FIELDS, bodyContracts.BODY_FIELDS);
    assert.equal(contracts.BODY_GROUPS, bodyContracts.BODY_GROUPS);
    assert.equal(contracts.bodyFieldLevel, bodyContracts.bodyFieldLevel);
    assert.deepEqual(bodyContracts.BODY_GROUPS, ["pet", "assistant", "memory", "workspace", "platform"]);
  });
});
describe("B0.2 运行时 body 契约 vendor（打包后无 node_modules 也能加载）", () => {
  it("dist/vendor/pet-body-contracts.cjs 与 @xpet/contracts/body 的字段契约一致", () => {
    const vendor = require("../../dist/vendor/pet-body-contracts.cjs");
    const real = require("@xpet/contracts/body");
    for (const k of ["BODY_GROUPS", "BODY_FIELD_LEVELS", "BODY_CAPABILITY_KINDS", "BODY_PROVIDER_KINDS", "BODY_TOOL_KINDS", "BODY_FIELDS"]) {
      assert.deepEqual(vendor[k], real[k], k);
    }
    assert.equal(typeof vendor.bodyFieldLevel, "function");
  });
  it("body/contracts.js 在 dev/test 下走 @xpet/contracts/body 真源", () => {
    const c = require("../../src/body/contracts.js");
    const real = require("@xpet/contracts/body");
    assert.equal(c.BODY_FIELDS, real.BODY_FIELDS);
  });
});
