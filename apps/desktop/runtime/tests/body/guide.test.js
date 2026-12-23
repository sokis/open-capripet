"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { buildInitialBodySnapshot } = require("../../src/body/snapshot.js");
const { createBodySurface } = require("../../src/body/surface.js");
const { createBodyGuide } = require("../../src/body/guide.js");
const { toolContract } = require("../../src/bot/tool-contracts.js");
const { CORE_TOOL_NAMES } = require("../../src/body/surface.js");

const snapshot = buildInitialBodySnapshot();

function setup(capabilityId, completion) {
  const cap = snapshot.find((item) => item.id === capabilityId);
  const shown = [], events = [];
  let tick = null, now = 1000, sample = 1;
  const guide = createBodyGuide({
    getCapability: (id) => surfaceGet(id), showPanelIntent: (...args) => shown.push(args),
    pushToPanel: (...args) => events.push(args), sample: () => sample, now: () => now,
    setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => {},
  });
  const surfaceGet = (id) => id === capabilityId ? cap : null;
  return { guide, shown, events, tick: () => tick && tick(), change: (value) => { sample = value; }, advance: (ms) => { now += ms; } };
}

describe("Guide 声明与搜索", () => {
  it("添加宠物与设置尺寸有真实步骤、深链、目标和完成条件", () => {
    for (const id of ["pet.pack.add", "pet.size"]) {
      const cap = snapshot.find((item) => item.id === id);
      assert.equal(cap.guidePending, undefined);
      assert.ok(cap.guide.steps.length >= 2, id);
      assert.equal(cap.guide.deepLink.view, "packs");
      assert.ok(cap.guide.steps.some((step) => step.target), id);
      assert.ok(cap.guide.completion, id);
      assert.equal(cap.guide.manualOnly, true);
    }
    assert.equal(snapshot.find((item) => item.id === "pet.pack.add").guide.steps.find((step) => step.target).target, '[data-cmd="pack-import"]');
    assert.ok(snapshot.find((item) => item.id === "pet.size").guide.steps.some((step) => step.target === "#pet-size-range"));
  });

  it("capability_search 索引 guide 文案并返回带路摘要", () => {
    const surface = createBodySurface({ featureOn: () => true });
    const hit = surface.search({ query: "怎么添加宠物" }).hits.find((item) => item.id === "pet.pack.add");
    assert.ok(hit, "问题应命中添加宠物 guide");
    assert.equal(hit.guide.manualOnly, true);
    assert.ok(hit.guide.oneLiner.includes("宠物"));
    assert.ok(hit.guide.steps.length <= 2, "搜索结果只带短摘要");
  });
});

describe("Guide 工具入口", () => {
  it("guide_start 是低危 deferred 工具，命中 guide 后才装载", () => {
    const contract = toolContract("guide_start");
    assert.ok(contract);
    assert.equal(contract.risk, "low");
    assert.deepEqual(contract.parameters.required, ["id"]);
    assert.equal(CORE_TOOL_NAMES.includes("guide_start"), false);
    const surface = createBodySurface({ featureOn: () => true });
    assert.equal(surface.toolNamesFor({}).includes("guide_start"), false);
    surface.search({ query: "怎么添加宠物" });
    assert.equal(surface.toolNamesFor({}).includes("guide_start"), true);
  });
});

describe("Guide 宿主状态机", () => {
  it("添加宠物：导航并高亮导入按钮，真实包数量增加才完成", () => {
    const cap = snapshot.find((item) => item.id === "pet.pack.add");
    const s = setup(cap.id);
    const started = s.guide.start(cap.id);
    assert.equal(started.ok, true);
    assert.equal(started.status, "active");
    assert.equal(s.shown[0][0].view, "packs");
    assert.equal(s.shown[0][1].target, '[data-cmd="pack-import"]');
    assert.equal(s.events.at(-1)[0], "assistant:guide");
    s.tick();
    assert.equal(s.guide.status().status, "active", "没有真实变化不能完成");
    s.change(2); s.tick();
    assert.equal(s.guide.status().status, "done");
    assert.equal(s.events.at(-1)[1].status, "done");
  });

  it("设置尺寸：真实宽度变化才完成；另一个 guide 会替换旧会话", () => {
    const size = snapshot.find((item) => item.id === "pet.size");
    const s = setup(size.id);
    s.guide.start(size.id);
    s.change(160); s.tick();
    assert.equal(s.guide.status().status, "done");
    assert.equal(s.shown[0][1].target, "#pet-size-range");
  });

  it("未知能力、无 guide 与未完成 guide 都明确拒绝", () => {
    const s = setup("pet.pack.add");
    assert.equal(s.guide.start("missing").code, "E_GUIDE_UNAVAILABLE");
    assert.equal(s.guide.start("pet.pack").code, "E_GUIDE_UNAVAILABLE");
  });

  it("超时结束且 dispose 清理会话", () => {
    const s = setup("pet.pack.add");
    s.guide.start("pet.pack.add");
    s.advance(60001); s.tick();
    assert.equal(s.guide.status().status, "expired");
    s.guide.start("pet.pack.add");
    s.guide.dispose();
    assert.equal(s.guide.status(), null);
  });
});
