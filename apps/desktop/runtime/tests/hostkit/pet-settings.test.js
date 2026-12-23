"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { applyPetSetting, PET_SETTING_KEYS } = require("../../src/hostkit/pet-settings.js");

const makeDeps = () => {
  const calls = [];
  return {
    calls,
    deps: {
      settings: {},
      saveState: (state) => calls.push(["save", state]),
      pushSettings: () => calls.push(["push"]),
    },
  };
};

describe("pet-settings 单源写入", () => {
  it("托盘里的 autoPanel 是合法设置项，会落盘并推送", () => {
    const { deps, calls } = makeDeps();
    assert.equal(PET_SETTING_KEYS.has("autoPanel"), true);
    assert.deepEqual(applyPetSetting(deps, "autoPanel", true), { ok: true });
    assert.equal(deps.settings.autoPanel, true);
    assert.equal(calls.filter(([kind]) => kind === "save").length, 1);
    assert.equal(calls.filter(([kind]) => kind === "push").length, 1);
  });

  it("ringOnDoubleClick 是合法设置项，默认由调用方写入", () => {
    const { deps, calls } = makeDeps();
    assert.equal(PET_SETTING_KEYS.has("ringOnDoubleClick"), true);
    assert.deepEqual(applyPetSetting(deps, "ringOnDoubleClick", false), { ok: true });
    assert.equal(deps.settings.ringOnDoubleClick, false);
    assert.equal(calls.filter(([kind]) => kind === "save").length, 1);
  });

  it("未知 key 拒绝且不写任何状态", () => {
    const { deps, calls } = makeDeps();
    assert.deepEqual(applyPetSetting(deps, "not-a-setting", true), {
      ok: false,
      error: "unknown-setting",
    });
    assert.deepEqual(deps.settings, {});
    assert.deepEqual(calls, []);
  });
});
