"use strict";
// B1：bodyActuator.extensionSet —— 资料片启停事务（同值幂等 / 未知 id / 失败 rolledBack / 缺 host / 不抛未捕获异常）。
// 只测 createBodyActuator 的 extensionSet 与既有 extensions()/play()/story() 不被破坏；
// 真正的 packHost 事务回滚由 --gate-extensions / --gate-b1 走真实 Electron 覆盖。
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBodyActuator } = require("../../src/body/actuator.js");

function makeHost(opts = {}) {
  const calls = [];
  const ext = () => [
    { id: "poseidon-dlc", name: "海王·海底", enabled: opts.poseidon === true },
    { id: "companion-dlc", name: "陪伴", enabled: true },
  ];
  const exts = ext();
  const host = {
    calls,
    exts,
    extensionList: () => {
      if (opts.listThrows) throw new Error("list blew up");
      if (opts.listBad) return null;
      return exts.map((e) => ({ ...e }));
    },
    setExtensionEnabled: async (id, enabled) => {
      calls.push([id, enabled]);
      if (opts.throws) throw new Error("renderer blew up");
      if (opts.fail) {
        return {
          ok: false, error: opts.failError || "renderer-not-ready",
          rolledBack: opts.rolledBack === true, extensions: exts.map((e) => ({ ...e })),
        };
      }
      const target = exts.find((e) => e.id === id);
      if (target) target.enabled = enabled;
      return { ok: true, extensions: exts.map((e) => ({ ...e })) };
    },
  };
  return host;
}

function make(host) {
  const actuator = createBodyActuator({
    findAction: () => null,
    sendAction: () => true,
    getPackHost: () => host,
    timeoutMs: 20, log: () => {},
  });
  return actuator;
}

test("extensionSet：开启/停用走 host.setExtensionEnabled；成功返回 {ok:true,id,enabled,unchanged:false,extensions}", async () => {
  const host = makeHost();
  const a = make(host);
  const on = await a.extensionSet("poseidon-dlc", true);
  assert.equal(on.ok, true);
  assert.equal(on.id, "poseidon-dlc");
  assert.equal(on.enabled, true);
  assert.equal(on.unchanged, false);
  assert.deepEqual(host.calls, [["poseidon-dlc", true]]);
  assert.equal(host.exts.find((e) => e.id === "poseidon-dlc").enabled, true);
  assert.deepEqual(on.extensions, [
    { id: "poseidon-dlc", name: "海王·海底", enabled: true },
    { id: "companion-dlc", name: "陪伴", enabled: true },
  ]);

  const off = await a.extensionSet("companion-dlc", false);
  assert.equal(off.ok, true);
  assert.equal(off.enabled, false);
  assert.equal(off.unchanged, false);
  assert.equal(host.exts.find((e) => e.id === "companion-dlc").enabled, false);
  assert.deepEqual(host.calls, [["poseidon-dlc", true], ["companion-dlc", false]]);
});

test("extensionSet：同值幂等 —— 不调 setExtensionEnabled、不重复写，返回 unchanged:true", async () => {
  const host = makeHost({ poseidon: true });
  const a = make(host);
  const same = await a.extensionSet("poseidon-dlc", true);
  assert.equal(same.ok, true);
  assert.equal(same.id, "poseidon-dlc");
  assert.equal(same.enabled, true);
  assert.equal(same.unchanged, true);
  assert.deepEqual(host.calls, [], "同值不得再触发 host 切换（避免重复 reload/回滚）");
  assert.equal(host.exts.find((e) => e.id === "poseidon-dlc").enabled, true);
  assert.ok(Array.isArray(same.extensions) && same.extensions.length === 2);

  // 已停用的停用：同样幂等
  const a2 = make(makeHost());
  const sameOff = await a2.extensionSet("poseidon-dlc", false);
  assert.equal(sameOff.ok, true);
  assert.equal(sameOff.unchanged, true);
  assert.equal(a2.timeoutMs, 20);
});

test("extensionSet：未知 id 抛错前拒绝（E_EXTENSION），不调 setExtensionEnabled", async () => {
  const host = makeHost();
  const a = make(host);
  const r = await a.extensionSet("nope", true);
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_EXTENSION");
  assert.match(r.message, /没有这个资料片 id/);
  assert.deepEqual(host.calls, []);
  assert.equal(host.exts.find((e) => e.id === "poseidon-dlc").enabled, false, "无副作用");
});

test("extensionSet：host 失败返回 {ok:false,code:E_EXTENSION,rolledBack}；host 抛错也只 resolve 不 reject", async () => {
  const rolled = makeHost({ fail: true, rolledBack: true });
  const r1 = await make(rolled).extensionSet("poseidon-dlc", true);
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "E_EXTENSION");
  assert.equal(r1.rolledBack, true);
  assert.match(r1.message, /renderer-not-ready/);

  const plain = makeHost({ fail: true, rolledBack: false });
  const r2 = await make(plain).extensionSet("poseidon-dlc", true);
  assert.equal(r2.ok, false);
  assert.equal(r2.code, "E_EXTENSION");
  assert.equal(r2.rolledBack, false);

  const throwing = makeHost({ throws: true });
  let r3;
  await assert.doesNotReject(async () => { r3 = await make(throwing).extensionSet("poseidon-dlc", true); });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, "E_EXTENSION");
  assert.equal(r3.rolledBack, false);
  assert.match(r3.message, /renderer blew up/);
  assert.equal(throwing.exts.find((e) => e.id === "poseidon-dlc").enabled, false, "抛错后不得谎报已切换");
});

test("extensionSet：参数校验（id 1–64 字符串、enabled boolean）→ E_ARGS，不触达 host", async () => {
  const host = makeHost();
  const a = make(host);
  for (const id of ["", "   ", null, undefined, 123, "x".repeat(65), "bad\nid"]) {
    const r = await a.extensionSet(id, true);
    assert.equal(r.ok, false, `id=${String(id).slice(0, 20)}`);
    assert.equal(r.code, "E_ARGS", `id=${String(id).slice(0, 20)}`);
  }
  for (const enabled of ["true", "false", 1, 0, null, undefined, {}]) {
    const r = await a.extensionSet("poseidon-dlc", enabled);
    assert.equal(r.ok, false, `enabled=${String(enabled)}`);
    assert.equal(r.code, "E_ARGS", `enabled=${String(enabled)}`);
  }
  assert.deepEqual(host.calls, [], "参数非法不得切换资料片");
  assert.equal(host.exts.find((e) => e.id === "poseidon-dlc").enabled, false);
});

test("extensionSet：缺 getPackHost / host 无 extensionList / 无 setExtensionEnabled / getter 抛错 → E_EXTENSION 固定文案", async () => {
  const cases = [
    null,
    {},
    { extensionList: () => [] },
    { setExtensionEnabled: async () => ({ ok: true, extensions: [] }) },
  ];
  for (const host of cases) {
    const r = await make(host).extensionSet("poseidon-dlc", true);
    assert.equal(r.ok, false);
    assert.equal(r.code, "E_EXTENSION");
    assert.equal(r.message, "当前环境不能切换资料片");
  }
  const boom = createBodyActuator({
    findAction: () => null, sendAction: () => true, log: () => {},
    getPackHost: () => { throw new Error("no pack host yet"); },
  });
  const r = await boom.extensionSet("poseidon-dlc", true);
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_EXTENSION");
  assert.equal(r.message, "当前环境不能切换资料片");

  // extensionList 抛错 / 返回非数组 → 当作空列表 → 未知 id，不崩溃
  const listThrows = make(makeHost({ listThrows: true }));
  const rt = await listThrows.extensionSet("poseidon-dlc", true);
  assert.equal(rt.ok, false);
  assert.equal(rt.code, "E_EXTENSION");
  const listBad = make(makeHost({ listBad: true }));
  const rb = await listBad.extensionSet("poseidon-dlc", true);
  assert.equal(rb.ok, false);
  assert.equal(rb.code, "E_EXTENSION");
});

test("extensionSet 不破坏既有返回：play / story / extensions 仍在，extensions({action:'list'}) 语义不变", async () => {
  const host = makeHost();
  const a = make(host);
  assert.equal(typeof a.play, "function");
  assert.equal(typeof a.story, "function");
  assert.equal(typeof a.extensions, "function");
  assert.equal(typeof a.extensionSet, "function");
  assert.equal(typeof a.guideStart, "function");

  const list = a.extensions({ action: "list" });
  assert.equal(list.ok, true);
  assert.deepEqual(list.extensions, [
    { id: "poseidon-dlc", name: "海王·海底", enabled: false },
    { id: "companion-dlc", name: "陪伴", enabled: true },
  ]);
  assert.equal(a.story({ action: "list" }).ok, true);
  assert.equal(a.debug().timeoutMs, 20);
  assert.equal(typeof a.debug().accepted, "number");
});
