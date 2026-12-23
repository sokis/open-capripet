"use strict";
// CapabilityRegistry 的校验骨架：负向用例（改坏快照应被拦下）＋ 最小注册 / 注销 / 快照生命周期。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const body = require("../../src/body/index.js");
const { TOOL_FAMILIES } = require("../../src/companion/policy.js");
const {
  BodyContractError,
  CapabilityRegistry,
  createInitialBodyRegistry,
  createValidationContext,
  validateBodyCapability,
  validateBodyCapabilities,
  expectedFamilyMap,
  bodyToolNames,
} = body;

const snapshot = body.buildInitialBodySnapshot();
const clone = (value) => JSON.parse(JSON.stringify(value));
const find = (id) => snapshot.find((cap) => cap.id === id);
const copyOf = (id) => clone(find(id));
const errorsFor = (cap) => validateBodyCapability(cap, createValidationContext({ toolFamilies: TOOL_FAMILIES }));

function expectError(errors, needle) {
  assert.ok(errors.some((e) => e.includes(needle)), `期望错误含「${needle}」，实际：${JSON.stringify(errors)}`);
}
function catchContractError(fn) {
  try { fn(); } catch (e) {
    assert.ok(e instanceof BodyContractError, `期望 BodyContractError，收到 ${e && e.stack ? e.stack : e}`);
    return e;
  }
  assert.fail("应抛出 BodyContractError");
}

describe("校验器：基线通过", () => {
  it("初始快照 validateBodyCapabilities() 没有错误", () => {
    assert.deepEqual(validateBodyCapabilities(snapshot), []);
    assert.deepEqual(validateBodyCapabilities(createInitialBodyRegistry().list()), []);
  });

  it("expectedFamilyMap / bodyToolNames 与真源一致", () => {
    const map = expectedFamilyMap(TOOL_FAMILIES);
    assert.equal(map.get("pet_query"), "pet");
    assert.equal(map.get("bot_attention"), "memory");
    assert.equal(map.has("open_url"), false);
    const names = bodyToolNames();
    assert.equal(new Set(names).size, names.length);
    assert.deepEqual(names.slice().sort(), snapshot.flatMap((c) => (c.tools || []).map((t) => t.tool)).sort());
  });
});

describe("校验器：read 字段级别", () => {
  it("引用未注册字段 → 报错", () => {
    const cap = copyOf("pet.state");
    cap.read.digest.push("not_a_body_field");
    expectError(errorsFor(cap), "未注册字段");
  });

  it("read.digest 引用 detail 级字段 → 报错", () => {
    const cap = copyOf("pet.state");
    cap.read.digest = ["states"];
    cap.read.detail = [];
    expectError(errorsFor(cap), "只能引用 digest 级");
  });

  it("read.detail 引用 digest 级字段 → 报错（§3.1：detail 只能引用 detail 级）", () => {
    const cap = copyOf("pet.snapshot");
    cap.read.detail = ["state"];
    expectError(errorsFor(cap), "只能引用 detail 级");
  });

  it("read.detail 引用 internal 级字段 → 报错", () => {
    const cap = copyOf("pet.state");
    cap.read.detail = ["at"];
    expectError(errorsFor(cap), "只能引用 detail 级");
  });

  it("read 出现 digest / detail 之外的桶 → 报错", () => {
    const cap = copyOf("pet.state");
    cap.read.internal = ["at"];
    expectError(errorsFor(cap), "只允许 digest / detail");
  });
});

describe("校验器：id / group / provider / enabledBy", () => {
  it("group 非法 → 报错", () => {
    const cap = copyOf("pet.state");
    cap.group = "bogus";
    expectError(errorsFor(cap), "group 非法");
  });

  it("capability id 重复 → 报错", () => {
    const all = snapshot.concat([copyOf("pet.say")]);
    expectError(validateBodyCapabilities(all), "id 重复");
  });

  it("provider.id 未注册 → 报错", () => {
    const cap = copyOf("pet.state");
    cap.provider = { kind: "host", id: "host.nowhere" };
    const ctx = createValidationContext({ providerIds: body.initialBodyProviders().map((p) => p.id) });
    expectError(validateBodyCapability(cap, ctx), "未注册");
  });

  it("enabledBy 引用未登记 feature → 报错", () => {
    const cap = copyOf("pet.story");
    cap.enabledBy = ["pet.nope"];
    expectError(errorsFor(cap), "未登记的 feature");
  });

  it("canSession 覆盖只能是 false", () => {
    const cap = copyOf("pet.state");
    cap.tools[0].canSession = true;
    expectError(errorsFor(cap), "canSession");
  });
});

describe("校验器：tools 覆盖与 family", () => {
  it("工具覆盖缺失 → 报错", () => {
    const all = snapshot.filter((cap) => cap.id !== "pet.say");
    expectError(validateBodyCapabilities(all), "pet_say");
    expectError(validateBodyCapabilities(all), "没有被任何 capability 覆盖");
  });

  it("工具覆盖重复（两个 capability 抢同一个工具）→ 报错", () => {
    const extra = copyOf("pet.state");
    extra.id = "pet.state.duplicate";
    expectError(validateBodyCapabilities(snapshot.concat([extra])), "覆盖重复");
  });

  it("family 与 TOOL_FAMILIES 不等价 → 报错", () => {
    const cap = copyOf("pet.state");
    cap.tools[0].family = "memory";
    expectError(errorsFor(cap), "不等价");
  });

  it("未登记工具 → 报错；meta 工具（capability_search）不得进 tools", () => {
    const unknown = copyOf("pet.state");
    unknown.tools[0].tool = "not_a_real_tool";
    expectError(errorsFor(unknown), "未在 bot/tool-contracts 注册");
    const meta = copyOf("pet.state");
    meta.tools[0].tool = "capability_search";
    expectError(errorsFor(meta), "meta 工具");
  });
});

describe("校验器：notApplicable / guide / kind 一致性", () => {
  it("notApplicable 缺 reason → 报错", () => {
    const cap = copyOf("window");
    delete cap.notApplicable[0].reason;
    expectError(errorsFor(cap), "reason 必填");
  });

  it("notApplicable 的 action 为空 → 报错", () => {
    const cap = copyOf("window");
    cap.notApplicable[0].action = "  ";
    expectError(errorsFor(cap), "action 必须非空");
  });

  it("kind=not-applicable 缺 notApplicable → 报错", () => {
    const cap = copyOf("window");
    delete cap.notApplicable;
    expectError(errorsFor(cap), "必须给出 notApplicable");
  });

  it("kind=not-applicable 不能挂 read / tools", () => {
    const cap = copyOf("window");
    cap.read = { digest: ["state"] };
    expectError(errorsFor(cap), "不得同时声明 read / tools");
  });

  it("guide 与 guidePending 互斥；guide 形状要对", () => {
    // B1 第三波后 guidePending 清零：唯一带 guide 的只剩 pet.pack.add / pet.size。
    const cap = copyOf("pet.pack.add");
    cap.guidePending = "不应与 guide 同时出现";
    expectError(errorsFor(cap), "互斥");

    const cap2 = copyOf("pet.pack.add");
    cap2.guide = { questions: [], title: "", oneLiner: "", steps: [] };
    const errs = errorsFor(cap2);
    expectError(errs, "guide.questions");
    expectError(errs, "guide.steps");
    expectError(errs, "guide.title");
  });

  it("kind=guide 必须有 guide 或 guidePending", () => {
    const cap = copyOf("pet.pack.add");
    delete cap.guide;
    expectError(errorsFor(cap), "必须有 guide 或 guidePending");
  });

  it("kind=agent 没有任何 read / tools → 报错", () => {
    const cap = copyOf("pet.drive");
    delete cap.read;
    expectError(errorsFor(cap), "至少要有 read 或 tools");
  });

  it("summary 为空 → 报错（搜索面不可为空）", () => {
    const cap = copyOf("pet.state");
    cap.summary = "  ";
    expectError(errorsFor(cap), "summary");
  });
});

describe("CapabilityRegistry：最小注册 / 注销 / 快照", () => {
  it("初始注册表：5 个 host provider、5 次 generation、整表校验通过", () => {
    const registry = createInitialBodyRegistry();
    assert.equal(registry.providers().length, 5);
    assert.equal(registry.generation, 5);
    assert.equal(registry.list().length, snapshot.length);
    assert.deepEqual(registry.validate(), []);
    assert.equal(registry.assertValid(), registry);
  });

  it("list / get / snapshot 返回深拷贝，外部改动不污染注册表", () => {
    const registry = createInitialBodyRegistry();
    const got = registry.get("pet.state");
    got.summary = "MUTATED";
    got.tools[0].kind = "read";
    assert.notEqual(registry.get("pet.state").summary, "MUTATED");
    assert.equal(registry.get("pet.state").tools[0].kind, "act");
    const listed = registry.list();
    listed[0].label = "MUTATED";
    assert.notEqual(registry.list()[0].label, "MUTATED");
    assert.equal(registry.get("nope"), null);
    const snap = registry.snapshot();
    assert.equal(snap.generation, registry.generation);
    assert.equal(snap.providers.length, 5);
    assert.deepEqual(snap.capabilities, snapshot);
  });

  it("unregister 会让覆盖失效（generation 递增），重新 register 恢复", () => {
    const registry = createInitialBodyRegistry();
    const before = registry.generation;
    const saved = registry.get("pet.say");
    assert.equal(registry.unregister("pet.say"), true);
    assert.equal(registry.unregister("pet.say"), false);
    assert.equal(registry.generation, before + 1);
    expectError(registry.validate(), "pet_say");
    registry.register(saved);
    assert.equal(registry.generation, before + 2);
    assert.deepEqual(registry.validate(), []);
    assert.equal(registry.has("pet.say"), true);
  });

  it("removeProvider 会移除它名下全部 capability，并让对应工具覆盖缺失", () => {
    const registry = createInitialBodyRegistry();
    const before = registry.generation;
    assert.equal(registry.removeProvider("host.workspace"), true);
    assert.equal(registry.removeProvider("host.workspace"), false);
    assert.equal(registry.generation, before + 1);
    assert.equal(registry.providers().length, 4);
    assert.equal(registry.has("workspace"), false);
    assert.equal(registry.has("media.screen"), false);
    const errs = registry.validate();
    for (const name of ["workspace_list", "workspace_read", "workspace_write", "screen_capture", "user_pick_image"]) {
      expectError(errs, name);
    }
  });

  it("register 校验失败会抛 BodyContractError，且注册表不变", () => {
    const registry = createInitialBodyRegistry();
    const before = registry.generation;
    const bad = copyOf("pet.state");
    bad.id = "pet.state.bad";
    bad.group = "bogus";
    const err = catchContractError(() => registry.register(bad));
    expectError(err.errors, "group 非法");
    assert.equal(registry.has("pet.state.bad"), false);
    assert.equal(registry.generation, before);
  });

  it("register 重复 id 会抛错；未知 provider 的 capability 不能注册", () => {
    const registry = createInitialBodyRegistry();
    catchContractError(() => registry.register(registry.get("pet.state")));

    const fresh = new CapabilityRegistry();
    const err = catchContractError(() => fresh.register(copyOf("pet.state")));
    expectError(err.errors, "未注册");
    assert.equal(fresh.list().length, 0);
  });

  it("addProvider 拒绝重复 provider.id / 身份不一致，失败不落半截状态", () => {
    const registry = createInitialBodyRegistry();
    const before = registry.generation;
    const dup = { id: "host.pet", kind: "host", group: "pet", capabilities: [] };
    const err = catchContractError(() => registry.addProvider(dup));
    expectError(err.errors, "provider.id 重复");

    const fresh = new CapabilityRegistry();
    const mismatch = copyOf("pet.state");
    mismatch.provider = { kind: "host", id: "host.other" };
    const err2 = catchContractError(() => fresh.addProvider({ id: "host.pet", kind: "host", group: "pet", capabilities: [mismatch] }));
    expectError(err2.errors, "provider.id 应为 host.pet");
    assert.equal(fresh.providers().length, 0);
    assert.equal(fresh.list().length, 0);
    assert.equal(fresh.generation, 0);
    assert.equal(registry.generation, before);
  });

  it("空注册表可逐 provider 注入（机制不写死能力清单）", () => {
    const registry = new CapabilityRegistry();
    const providers = body.HOST_PROVIDERS;
    for (const provider of providers) registry.addProvider(provider);
    assert.deepEqual(registry.validate(), []);
    assert.equal(registry.list().length, snapshot.length);
    assert.deepEqual(registry.snapshot(), createInitialBodyRegistry().snapshot());
  });
});
