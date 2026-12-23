"use strict";
// B1 第三波：bodyActuator 的 packInfo / packSwitch / envInfo / envSet。
// 用轻量 fake packHost（info / switchTo / setLanguage / patchState / setManualEnv / setDisabledEnvs）覆盖：
// 成功 / 参数非法 / 语言互斥 / patchState 持久化 / 回退 / 宿主失败与抛错 / 无 host —— 全部不抛未捕获异常。
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBodyActuator } = require("../../src/body/actuator.js");

function makeHost(opts = {}) {
  const calls = [];
  const state = {
    packId: "capricorn", packName: "小羯", skinId: null, language: "zh",
    packMode: "pinned", skinMode: "auto", activePack: "capricorn", activeSkin: null,
    manualEnv: null, disabledEnvs: [],
  };
  const packs = [
    { id: "capricorn", name: "小羯", version: "1.0.0", builtin: true },
    { id: "test-pixel", name: "像素", version: "0.1.0", builtin: true },
  ];
  const skins = [{ id: "alt", name: "备用皮肤" }];
  const envs = [
    { id: "work-focus", name: "专注", priority: 10, overrideKeys: ["mul"] },
    { id: "night", name: "深夜", priority: 5, overrideKeys: ["mul", "dim"] },
  ];
  for (let i = 0; i < (opts.extraEnvs || 0); i++) envs.push({ id: `x${i}`, name: `X${i}`, priority: 1, overrideKeys: ["mul"] });
  const activeIds = () => {
    if (state.manualEnv) return state.disabledEnvs.includes(state.manualEnv) ? [] : [state.manualEnv];
    return ["work-focus"].filter((id) => !state.disabledEnvs.includes(id));
  };
  let infoCalls = 0;
  function info() {
    infoCalls += 1;
    if (opts.infoThrows === true || (opts.infoThrowsAfter && infoCalls > opts.infoThrowsAfter)) throw new Error("info blew up");
    const active = new Set(activeIds());
    return {
      packId: state.packId, packName: state.packName, skinId: state.skinId, language: state.language,
      packMode: state.packMode, skinMode: state.skinMode, activePack: state.activePack, activeSkin: state.activeSkin,
      manualEnv: state.manualEnv, disabledEnvs: state.disabledEnvs.slice(),
      packs: packs.map((p) => ({ ...p, active: p.id === state.packId })),
      skins: skins.map((s) => ({ ...s, active: s.id === state.skinId })),
      envs: envs.map((e) => ({
        ...e, manual: state.manualEnv === e.id, active: active.has(e.id), disabled: state.disabledEnvs.includes(e.id),
      })),
      languages: ["zh", "en"],
      // 以下内部字段绝不能透传给工具 / 模型：
      identity: { name: "should-not-leak" },
      targets: { pack: state.packId, secret: "targets-should-not-leak" },
      envIssues: [],
    };
  }
  const host = {
    state, calls, packs, skins, envs, info,
    async switchTo(target) {
      calls.push(["switchTo", { ...target }]);
      if (opts.switchThrows) throw new Error("renderer boom");
      if (opts.switchFail) return { ok: false, error: opts.switchError || "renderer-timeout" };
      if (target.pack !== undefined) {
        const pack = packs.find((p) => p.id === target.pack);
        state.packId = target.pack;
        state.packName = pack ? pack.name : target.pack;
        if (target.skin === undefined && opts.dropSkinOnPackSwitch) state.skinId = null;
      }
      if (target.skin !== undefined) state.skinId = opts.skinFallback ? null : target.skin;
      return { ok: true };
    },
    setLanguage(code) {
      calls.push(["setLanguage", code]);
      if (opts.langThrows) throw new Error("lang boom");
      if (opts.langFail) return { ok: false, error: "该包不支持这个语言" };
      state.language = code;
      return { ok: true };
    },
    // 真实 host 的 setManualEnv / setDisabledEnvs 返回 tick() 的 undefined：这里也返回 undefined。
    async setManualEnv(id) {
      calls.push(["setManualEnv", id]);
      if (opts.manualThrows) throw new Error("manual boom");
      if (opts.manualFail) return { ok: false, error: "manual fail" };
      state.manualEnv = id == null ? null : id;
      return undefined;
    },
    async setDisabledEnvs(ids) {
      calls.push(["setDisabledEnvs", Array.isArray(ids) ? ids.slice() : ids]);
      if (opts.disabledThrows) throw new Error("disabled boom");
      if (opts.disabledFail) return false;
      state.disabledEnvs = Array.isArray(ids) ? ids.slice() : [];
      return undefined;
    },
  };
  if (!opts.noPatchState) {
    host.patchState = async (patch) => {
      if (opts.patchThrows) throw new Error("patch blew up");
      calls.push(["patchState", { ...patch }]);
      Object.assign(state, patch);
    };
  }
  if (opts.noSwitchTo) delete host.switchTo;
  if (opts.noSetLanguage) delete host.setLanguage;
  if (opts.noSetters) { delete host.setManualEnv; delete host.setDisabledEnvs; }
  return host;
}

function make(host) {
  return createBodyActuator({
    findAction: () => null, sendAction: () => true, getPackHost: () => host, timeoutMs: 20, log: () => {},
  });
}

// ---------- packInfo ----------

test("packInfo：current / packs / skins / languages 白名单，不泄漏 identity / targets / 路径", async () => {
  const host = makeHost();
  host.state.skinId = "alt";
  host.state.skinMode = "pinned";
  const a = make(host);
  const r = await a.packInfo();
  assert.equal(r.ok, true);
  assert.deepEqual(r.current, { packId: "capricorn", packName: "小羯", skinId: "alt", language: "zh" });
  assert.deepEqual(r.packs, [
    { id: "capricorn", name: "小羯", version: "1.0.0", builtin: true, active: true },
    { id: "test-pixel", name: "像素", version: "0.1.0", builtin: true, active: false },
  ]);
  assert.deepEqual(r.skins, [{ id: "alt", name: "备用皮肤", active: true }]);
  assert.deepEqual(r.languages, ["zh", "en"]);
  const text = JSON.stringify(r);
  for (const leak of ["identity", "should-not-leak", "targets", "secret", "/Users", "envIssues", "configVersion"]) {
    assert.equal(text.includes(leak), false, `packInfo 不应包含 ${leak}`);
  }
});

test("packInfo：无 host / 无 info / info 抛错 → E_PACK_UNAVAILABLE，不抛未捕获", async () => {
  const noHost = createBodyActuator({ findAction: () => null, getPackHost: () => null, timeoutMs: 20, log: () => {} });
  const r1 = await noHost.packInfo();
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "E_PACK_UNAVAILABLE");

  const noInfo = await make({}).packInfo();
  assert.equal(noInfo.ok, false);
  assert.equal(noInfo.code, "E_PACK_UNAVAILABLE");

  const r3 = await make(makeHost({ infoThrows: true })).packInfo();
  assert.equal(r3.ok, false);
  assert.equal(r3.code, "E_PACK_UNAVAILABLE");
  assert.match(r3.message, /读取宠物包信息失败/);
});

// ---------- packSwitch: pack / skin ----------

test("packSwitch：换包走 switchTo({pack})；成功 patchState(packMode/activePack)；changed ['pack']，current 更新", async () => {
  const host = makeHost();
  const a = make(host);
  const r = await a.packSwitch({ pack: "test-pixel" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.current.packId, "test-pixel");
  assert.equal(r.current.packName, "像素");
  assert.deepEqual(r.changed, ["pack"]);
  assert.deepEqual(host.calls, [
    ["switchTo", { pack: "test-pixel" }],
    ["patchState", { packMode: "pinned", activePack: "test-pixel" }],
  ]);
  assert.equal(host.state.packId, "test-pixel");
  assert.equal(host.state.activePack, "test-pixel");
  assert.equal(host.state.packMode, "pinned");
  assert.equal(host.state.skinMode, "auto", "未请求 skin 且没有需回退的锁定皮肤 → 不改 skinMode");
});

test("packSwitch：原 skinMode=pinned 且新包回退基础皮肤 → 追加 skinMode:auto/activeSkin:null（参照 IPC packSwitchSkinPatch）", async () => {
  const host = makeHost({ dropSkinOnPackSwitch: true });
  host.state.skinId = "alt";
  host.state.skinMode = "pinned";
  host.state.activeSkin = "alt";
  const a = make(host);
  const r = await a.packSwitch({ pack: "test-pixel" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(host.calls[1], ["patchState", {
    packMode: "pinned", activePack: "test-pixel", skinMode: "auto", activeSkin: null,
  }]);
  assert.equal(r.current.skinId, null);
  assert.equal(host.state.skinMode, "auto");
  assert.equal(host.state.activeSkin, null);
  assert.deepEqual(r.changed, ["pack"]);
});

test("packSwitch：换皮肤 {skin} → switchTo({skin}) + patchState(skinMode:pin/auto, activeSkin 实际值)；空字符串 = 自动皮肤 null", async () => {
  const host = makeHost();
  const a = make(host);
  const on = await a.packSwitch({ skin: "alt" });
  assert.equal(on.ok, true, JSON.stringify(on));
  assert.equal(on.current.skinId, "alt");
  assert.deepEqual(on.changed, ["skin"]);
  assert.deepEqual(host.calls.slice(0, 2), [
    ["switchTo", { skin: "alt" }],
    ["patchState", { skinMode: "pinned", activeSkin: "alt" }],
  ]);
  assert.equal(host.state.skinId, "alt");
  assert.equal(host.state.skinMode, "pinned");

  host.calls.length = 0;
  const off = await a.packSwitch({ skin: "" });
  assert.equal(off.ok, true, JSON.stringify(off));
  assert.equal(off.current.skinId, null);
  assert.deepEqual(off.changed, ["skin"]);
  assert.deepEqual(host.calls.slice(0, 2), [
    ["switchTo", { skin: null }],
    ["patchState", { skinMode: "auto", activeSkin: null }],
  ]);
  assert.equal(host.state.skinId, null);
  assert.equal(host.state.skinMode, "auto");

  host.calls.length = 0;
  const offNull = await a.packSwitch({ skin: null });
  assert.equal(offNull.ok, true);
  assert.equal(host.calls[0][0], "switchTo");
  assert.deepEqual(host.calls[0][1], { skin: null });
});

test("packSwitch：换皮肤但宿主回退基础皮肤（实际 ≠ 请求）→ patchState skinMode:auto/activeSkin:null，不谎报成 pinned", async () => {
  const host = makeHost({ skinFallback: true });
  const a = make(host);
  const r = await a.packSwitch({ skin: "alt" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.current.skinId, null);
  assert.deepEqual(host.calls[1], ["patchState", { skinMode: "auto", activeSkin: null }]);
  assert.equal(host.state.skinMode, "auto");
  assert.equal(host.state.activeSkin, null);
});

test("packSwitch：pack + skin 同给 → 一次 switchTo 两个字段，patchState 同时写 pack 与 skin；changed ['pack','skin']", async () => {
  const host = makeHost();
  const a = make(host);
  const r = await a.packSwitch({ pack: "test-pixel", skin: "alt" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.current, { packId: "test-pixel", packName: "像素", skinId: "alt", language: "zh" });
  assert.deepEqual(r.changed, ["pack", "skin"]);
  assert.deepEqual(host.calls, [
    ["switchTo", { pack: "test-pixel", skin: "alt" }],
    ["patchState", { packMode: "pinned", activePack: "test-pixel", skinMode: "pinned", activeSkin: "alt" }],
  ]);
});

test("packSwitch：未知 pack / skin → E_ARGS，消息列可用 id；至少一项；类型非法 → E_ARGS；全都不调宿主", async () => {
  const host = makeHost();
  const a = make(host);
  const empty = await a.packSwitch({});
  assert.equal(empty.code, "E_ARGS");
  const badPack = await a.packSwitch({ pack: "nope" });
  assert.equal(badPack.code, "E_ARGS");
  assert.match(badPack.message, /capricorn/);
  assert.match(badPack.message, /test-pixel/);
  const badSkin = await a.packSwitch({ skin: "nope" });
  assert.equal(badSkin.code, "E_ARGS");
  assert.match(badSkin.message, /alt/);
  assert.equal((await a.packSwitch({ pack: 5 })).code, "E_ARGS");
  assert.equal((await a.packSwitch({ pack: "" })).code, "E_ARGS");
  assert.equal((await a.packSwitch({ skin: 7 })).code, "E_ARGS");
  assert.equal((await a.packSwitch({ language: 7 })).code, "E_ARGS");
  assert.equal((await a.packSwitch({ language: "" })).code, "E_ARGS");
  assert.deepEqual(host.calls, [], "参数非法不得触达宿主");
  assert.equal(host.state.packId, "capricorn");
});

test("packSwitch：language 不能与 pack / skin 同给 → E_ARGS（不调 switchTo / setLanguage）；未知 language → E_ARGS 列可用语言", async () => {
  const host = makeHost();
  const a = make(host);
  const a1 = await a.packSwitch({ pack: "test-pixel", language: "en" });
  assert.equal(a1.code, "E_ARGS");
  assert.match(a1.message, /language/);
  const a2 = await a.packSwitch({ skin: "alt", language: "en" });
  assert.equal(a2.code, "E_ARGS");
  const a3 = await a.packSwitch({ language: "fr" });
  assert.equal(a3.code, "E_ARGS");
  assert.match(a3.message, /zh/);
  assert.match(a3.message, /en/);
  assert.deepEqual(host.calls, []);
});

test("packSwitch：language 走 setLanguage，不 switchTo / 不 patchState；changed ['language']；同语言 → changed []", async () => {
  const host = makeHost();
  const a = make(host);
  const r = await a.packSwitch({ language: "en" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.current.language, "en");
  assert.deepEqual(r.changed, ["language"]);
  assert.deepEqual(host.calls, [["setLanguage", "en"]]);
  assert.equal(host.state.language, "en");

  host.calls.length = 0;
  const same = await a.packSwitch({ language: "en" });
  assert.equal(same.ok, true);
  assert.deepEqual(same.changed, []);
  assert.deepEqual(host.calls, [["setLanguage", "en"]]);
});

test("packSwitch：setLanguage 返回 ok:false / 抛错 → E_PACK_SWITCH；不 patchState、语言不变", async () => {
  const failHost = makeHost({ langFail: true });
  const r1 = await make(failHost).packSwitch({ language: "en" });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "E_PACK_SWITCH");
  assert.match(r1.message, /该包不支持这个语言/);
  assert.equal(failHost.state.language, "zh");
  assert.equal(failHost.calls.some(([name]) => name === "patchState"), false);

  const throwHost = makeHost({ langThrows: true });
  const r2 = await make(throwHost).packSwitch({ language: "en" });
  assert.equal(r2.code, "E_PACK_SWITCH");
  assert.match(r2.message, /lang boom/);
  assert.equal(throwHost.state.language, "zh");

  const noLang = makeHost({ noSetLanguage: true });
  const r3 = await make(noLang).packSwitch({ language: "en" });
  assert.equal(r3.code, "E_PACK_SWITCH");
  assert.equal(noLang.state.language, "zh");
});

test("packSwitch：switchTo 返回 ok:false / 抛错 / 缺方法 → E_PACK_SWITCH；不 patchState、状态保留原值", async () => {
  const failHost = makeHost({ switchFail: true, switchError: "renderer-timeout" });
  const r1 = await make(failHost).packSwitch({ pack: "test-pixel" });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "E_PACK_SWITCH");
  assert.match(r1.message, /renderer-timeout/);
  assert.equal(failHost.state.packId, "capricorn");
  assert.equal(failHost.calls.some(([name]) => name === "patchState"), false);

  const throwHost = makeHost({ switchThrows: true });
  const r2 = await make(throwHost).packSwitch({ pack: "test-pixel" });
  assert.equal(r2.code, "E_PACK_SWITCH");
  assert.match(r2.message, /renderer boom/);
  assert.equal(throwHost.state.packId, "capricorn");

  const noSwitch = makeHost({ noSwitchTo: true });
  const r3 = await make(noSwitch).packSwitch({ pack: "test-pixel" });
  assert.equal(r3.code, "E_PACK_SWITCH");
  assert.equal(noSwitch.state.packId, "capricorn");
});

test("packSwitch：无 host / 无 info → E_PACK_UNAVAILABLE；info 抛错 → E_PACK_UNAVAILABLE", async () => {
  const noHost = createBodyActuator({ findAction: () => null, getPackHost: () => null, timeoutMs: 20, log: () => {} });
  assert.equal((await noHost.packSwitch({ pack: "capricorn" })).code, "E_PACK_UNAVAILABLE");
  assert.equal((await make({}).packSwitch({ pack: "capricorn" })).code, "E_PACK_UNAVAILABLE");
  assert.equal((await make(makeHost({ infoThrows: true })).packSwitch({ pack: "capricorn" })).code, "E_PACK_UNAVAILABLE");
});

test("packSwitch：patchState 不存在 → 跳过仍成功；patchState 抛错 → 只记日志仍返回 ok:true（切换已成功，不谎报失败）", async () => {
  const noPatch = makeHost({ noPatchState: true });
  const r1 = await make(noPatch).packSwitch({ pack: "test-pixel" });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.deepEqual(r1.changed, ["pack"]);
  assert.equal(noPatch.state.packId, "test-pixel");

  const patchThrows = makeHost({ patchThrows: true });
  const r2 = await make(patchThrows).packSwitch({ pack: "test-pixel" });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.current.packId, "test-pixel");
  assert.deepEqual(r2.changed, ["pack"]);
  assert.equal(patchThrows.state.packId, "test-pixel");
});

// ---------- envInfo / envSet ----------

test("envInfo：manual / disabled / active / envs 白名单视图；manual 与 disabled 联动态", async () => {
  const host = makeHost();
  const a = make(host);
  const r = await a.envInfo();
  assert.equal(r.ok, true);
  assert.equal(r.manual, null);
  assert.deepEqual(r.disabled, []);
  assert.deepEqual(r.active, [{ id: "work-focus", name: "专注" }]);
  assert.deepEqual(r.envs, [
    { id: "work-focus", name: "专注", priority: 10, manual: false, active: true, disabled: false, overrideKeys: ["mul"] },
    { id: "night", name: "深夜", priority: 5, manual: false, active: false, disabled: false, overrideKeys: ["mul", "dim"] },
  ]);

  host.state.manualEnv = "night";
  const r2 = await a.envInfo();
  assert.equal(r2.manual, "night");
  assert.deepEqual(r2.active, [{ id: "night", name: "深夜" }]);
  assert.equal(r2.envs.find((e) => e.id === "night").manual, true);
  assert.equal(r2.envs.find((e) => e.id === "night").active, true);

  host.state.manualEnv = null;
  host.state.disabledEnvs = ["work-focus"];
  const r3 = await a.envInfo();
  assert.deepEqual(r3.disabled, ["work-focus"]);
  assert.deepEqual(r3.active, []);
  const text = JSON.stringify(r3);
  for (const leak of ["identity", "should-not-leak", "targets", "/Users"]) assert.equal(text.includes(leak), false);
});

test("envInfo：无 host / 无 info / info 抛错 → E_ENV_UNAVAILABLE", async () => {
  const noHost = createBodyActuator({ findAction: () => null, getPackHost: () => null, timeoutMs: 20, log: () => {} });
  assert.equal((await noHost.envInfo()).code, "E_ENV_UNAVAILABLE");
  assert.equal((await make({}).envInfo()).code, "E_ENV_UNAVAILABLE");
  assert.equal((await make(makeHost({ infoThrows: true })).envInfo()).code, "E_ENV_UNAVAILABLE");
});

test("envSet：只给 manualEnv → 只调 setManualEnv（不碰 disabled）；manual 生效", async () => {
  const host = makeHost();
  const a = make(host);
  const r = await a.envSet({ manualEnv: "night" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.manual, "night");
  assert.deepEqual(r.disabled, []);
  assert.deepEqual(r.active, [{ id: "night", name: "深夜" }]);
  assert.deepEqual(host.calls, [["setManualEnv", "night"]]);
  assert.equal(host.state.manualEnv, "night");
});

test("envSet：manualEnv:null（auto:true 的工具层载荷）→ setManualEnv(null) 清手动，回到自动情境", async () => {
  const host = makeHost();
  host.state.manualEnv = "night";
  const a = make(host);
  const r = await a.envSet({ manualEnv: null });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.manual, null);
  assert.deepEqual(r.active, [{ id: "work-focus", name: "专注" }]);
  assert.deepEqual(host.calls, [["setManualEnv", null]]);
  assert.equal(host.state.manualEnv, null);
});

test("envSet：只给 disabledEnvs → 去重后调 setDisabledEnvs，manual 不动", async () => {
  const host = makeHost();
  host.state.manualEnv = "night";
  const a = make(host);
  const r = await a.envSet({ disabledEnvs: ["work-focus", "work-focus", "night"] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.manual, "night");
  assert.deepEqual(r.disabled, ["work-focus", "night"]);
  assert.deepEqual(r.active, [], "manual 的 night 被停用 → 没有生效情境");
  assert.deepEqual(host.calls, [["setDisabledEnvs", ["work-focus", "night"]]]);
  assert.equal(host.state.manualEnv, "night");
  assert.deepEqual(host.state.disabledEnvs, ["work-focus", "night"]);

  host.calls.length = 0;
  const cleared = await a.envSet({ disabledEnvs: [] });
  assert.equal(cleared.ok, true);
  assert.deepEqual(cleared.disabled, []);
  assert.deepEqual(host.calls, [["setDisabledEnvs", []]]);
});

test("envSet：manual + disabled 同给 → 先 setManualEnv 再 setDisabledEnvs", async () => {
  const host = makeHost();
  const a = make(host);
  const r = await a.envSet({ manualEnv: "night", disabledEnvs: ["work-focus"] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.manual, "night");
  assert.deepEqual(r.disabled, ["work-focus"]);
  assert.deepEqual(r.active, [{ id: "night", name: "深夜" }]);
  assert.deepEqual(host.calls, [["setManualEnv", "night"], ["setDisabledEnvs", ["work-focus"]]]);
});

test("envSet：未知 manual / 未知 disabled / 非数组 / 非字符串 / 去重后 >20 → E_ARGS，不调宿主", async () => {
  const host = makeHost({ extraEnvs: 21 });
  const a = make(host);
  const badManual = await a.envSet({ manualEnv: "nope" });
  assert.equal(badManual.code, "E_ARGS");
  assert.match(badManual.message, /work-focus/);
  assert.match(badManual.message, /night/);
  const badDisabled = await a.envSet({ disabledEnvs: ["nope"] });
  assert.equal(badDisabled.code, "E_ARGS");
  assert.equal((await a.envSet({ disabledEnvs: "work-focus" })).code, "E_ARGS");
  assert.equal((await a.envSet({ disabledEnvs: ["work-focus", 5] })).code, "E_ARGS");
  assert.equal((await a.envSet({ disabledEnvs: [""] })).code, "E_ARGS");
  assert.equal((await a.envSet({ manualEnv: 5 })).code, "E_ARGS");
  assert.equal((await a.envSet({})).code, "E_ARGS");
  const tooMany = await a.envSet({ disabledEnvs: Array.from({ length: 21 }, (_, i) => `x${i}`) });
  assert.equal(tooMany.code, "E_ARGS");
  assert.match(tooMany.message, /最多 20/);
  assert.deepEqual(host.calls, [], "参数非法不得触达宿主");
  assert.equal(host.state.manualEnv, null);
  assert.deepEqual(host.state.disabledEnvs, []);
});

test("envSet：宿主 setManualEnv 返回 ok:false / 抛错 → E_ENV_SET；不改状态、不继续 disabled", async () => {
  const failHost = makeHost({ manualFail: true });
  const r1 = await make(failHost).envSet({ manualEnv: "night", disabledEnvs: ["work-focus"] });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "E_ENV_SET");
  assert.match(r1.message, /设置手动情境失败/);
  assert.equal(failHost.state.manualEnv, null);
  assert.equal(failHost.calls.some(([name]) => name === "setDisabledEnvs"), false, "manual 失败后不再调 disabled");
  assert.equal(failHost.calls.some(([name]) => name === "info" || name === "patchState"), false);

  const throwHost = makeHost({ manualThrows: true });
  const r2 = await make(throwHost).envSet({ manualEnv: "night" });
  assert.equal(r2.code, "E_ENV_SET");
  assert.match(r2.message, /manual boom/);
  assert.equal(throwHost.state.manualEnv, null);
});

test("envSet：宿主 setDisabledEnvs 返回 false / 抛错 → E_ENV_SET；不改 disabled", async () => {
  const failHost = makeHost({ disabledFail: true });
  const r1 = await make(failHost).envSet({ disabledEnvs: ["work-focus"] });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "E_ENV_SET");
  assert.match(r1.message, /设置停用情境失败/);
  assert.deepEqual(failHost.state.disabledEnvs, []);

  const throwHost = makeHost({ disabledThrows: true });
  const r2 = await make(throwHost).envSet({ disabledEnvs: ["work-focus"] });
  assert.equal(r2.code, "E_ENV_SET");
  assert.match(r2.message, /disabled boom/);
  assert.deepEqual(throwHost.state.disabledEnvs, []);
});

test("envSet：无 host / 无 info / info 抛错 → E_ENV_UNAVAILABLE；缺 setter → E_ENV_SET；不抛未捕获", async () => {
  const noHost = createBodyActuator({ findAction: () => null, getPackHost: () => null, timeoutMs: 20, log: () => {} });
  assert.equal((await noHost.envSet({ manualEnv: "night" })).code, "E_ENV_UNAVAILABLE");
  assert.equal((await make({}).envSet({ manualEnv: "night" })).code, "E_ENV_UNAVAILABLE");
  assert.equal((await make(makeHost({ infoThrows: true })).envSet({ manualEnv: "night" })).code, "E_ENV_UNAVAILABLE");
  assert.equal((await make(makeHost({ noSetters: true })).envSet({ manualEnv: "night" })).code, "E_ENV_SET");
});

test("envSet：写入后 info 失败 → 用 before + 本次改动拼回结果，不抛未捕获", async () => {
  const host = makeHost({ infoThrowsAfter: 1 });
  const r = await make(host).envSet({ manualEnv: "night", disabledEnvs: ["work-focus"] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.manual, "night");
  assert.deepEqual(r.disabled, ["work-focus"]);
  assert.equal(host.state.manualEnv, "night");
  assert.deepEqual(host.state.disabledEnvs, ["work-focus"]);
});
