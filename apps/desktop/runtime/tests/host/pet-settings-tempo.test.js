"use strict";
// 节奏档位是「选项型设置」：校验枚举、落盘、并立刻推给渲染器。
// 这里用假 deps 直接跑 applyPetSetting，不启 Electron。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { applyPetSetting, PET_CHOICE_SETTINGS } = require("../../src/hostkit/pet-settings.js");

function deps(extra = {}) {
  const sent = [];
  const saved = [];
  const pushed = [];
  return {
    sent, saved, pushed,
    settings: {},
    win: { isDestroyed: () => false, webContents: { send: (ch, v) => sent.push([ch, v]) } },
    saveState: (patch) => saved.push(patch),
    pushSettings: () => pushed.push(true),
    ...extra,
  };
}

describe("节奏档位设置", () => {
  it("合法值：落盘 + 立刻发 pet:cmd tempo + 推设置", () => {
    const d = deps();
    const r = applyPetSetting(d, "tempoPreset", "calm");
    assert.equal(r.ok, true);
    assert.equal(d.settings.tempoPreset, "calm");
    assert.deepEqual(d.saved, [{ settings: { tempoPreset: "calm" } }]);
    assert.deepEqual(d.sent, [["pet:cmd", { type: "tempo", preset: "calm" }]]);
    assert.equal(d.pushed.length, 1);
  });

  it("非法值一律拒绝，且不落盘不推送", () => {
    const d = deps();
    for (const bad of ["", "fast", "CALM", null, undefined, 0]) {
      const r = applyPetSetting(d, "tempoPreset", bad);
      assert.equal(r.ok, false);
      assert.equal(r.error, "bad-value");
    }
    assert.deepEqual(d.sent, []);
    assert.deepEqual(d.saved, []);
    assert.equal(d.settings.tempoPreset, undefined);
  });

  it("枚举表就是三档，与 tempo.js 的 preset 同名", () => {
    assert.deepEqual(PET_CHOICE_SETTINGS.tempoPreset, ["calm", "normal", "lively"]);
    const tempo = require("../../dist/vendor/renderer/pet-timing.js");
    assert.deepEqual(Object.keys(tempo.TEMPO_PRESETS).sort(), ["calm", "lively", "normal"]);
  });

  it("未知 key 仍返回 unknown-setting（没把开关的路由改坏）", () => {
    assert.equal(applyPetSetting(deps(), "nope", true).error, "unknown-setting");
  });
});
