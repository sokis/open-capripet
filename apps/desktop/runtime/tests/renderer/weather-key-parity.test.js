"use strict";
// 天气键唯一真源：渲染器不能 import TS，所以只能靠一致性测试盯住两边不漂移。
// 真源 = packages/pet-spec/src/weather.ts（经 vendor/pet-core.cjs 暴露给宿主）。
// 渲染器 = runtime/intent-model.js 的 weatherKey（when 条件用）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const core = require("../../dist/vendor/pet-core.cjs");
const model = require("../../dist/vendor/renderer/pet-intent-model.js");

const CASES = [
  null, undefined, {},
  { snow: true }, { storm: true }, { rain: true }, { wind: 55 }, { wind: 30 }, { wind: 29 },
  { snow: true, storm: true, rain: true },
  { storm: true, rain: true, wind: 90 },
  { rain: true, wind: 90 },
  { rain: false, snow: false, storm: false, wind: 0 },
];

describe("weatherKey 一致性（渲染器 vs pet-spec）", () => {
  it("同一张快照两边必须给出同一个键", () => {
    for (const c of CASES) {
      assert.equal(model.weatherKey(c), core.weatherKey(c), `mismatch for ${JSON.stringify(c)}`);
    }
  });

  it("优先级是雪 > 雷暴 > 雨 > 风 > 晴", () => {
    assert.equal(core.weatherKey({ snow: true, storm: true }), "snow");
    assert.equal(core.weatherKey({ storm: true, rain: true }), "storm");
    assert.equal(core.weatherKey({ rain: true, wind: 99 }), "rain");
    assert.equal(core.weatherKey({ wind: 99 }), "wind");
  });
});

describe("weatherKey 的词表边界", () => {
  it("行为词表是 5 值（含 storm/wind），规则词表是 3 值——别混用", () => {
    assert.equal(core.weatherKey({ storm: true }), "storm");
    assert.equal(core.ruleWeatherKey({ storm: true }), "rain");
    assert.equal(core.weatherKey({ wind: 55 }), "wind");
    assert.equal(core.ruleWeatherKey({ wind: 55 }), "clear");
    // 渲染器 when 条件用 5 值词表；交互规则只能在宿主用 3 值词表
    assert.equal(model.weatherKey({ storm: true }), "storm");
  });
});
