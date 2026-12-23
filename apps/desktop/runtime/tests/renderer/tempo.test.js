"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const t = require("../../dist/vendor/renderer/pet-timing.js");

const cfg = (tempo) => ({ behaviors: { tempo } });

describe("tempo 节奏档位", () => {
  it("三档的顺序：calm 比 normal 慢、lively 比 normal 快", () => {
    const calm = t.resolveTempo(cfg({ preset: "calm" }));
    const normal = t.resolveTempo(cfg({ preset: "normal" }));
    const lively = t.resolveTempo(cfg({ preset: "lively" }));
    assert.ok(calm.seam > normal.seam && normal.seam > lively.seam);
    assert.ok(calm.roam > normal.roam && normal.roam > lively.roam);
    assert.ok(calm.arrive > normal.arrive && normal.arrive > lively.arrive);
  });

  it("没配置时就是 normal（1.0），行为与以前完全一致", () => {
    for (const c of [undefined, null, {}, cfg(undefined)]) {
      const r = t.resolveTempo(c);
      assert.deepEqual([r.seam, r.arrive, r.roam], [1, 1, 1]);
      assert.equal(r.preset, "normal");
    }
  });

  it("显式倍数优先于 preset，非法值回落", () => {
    const r = t.resolveTempo(cfg({ preset: "calm", seam: 2 }));
    assert.equal(r.seam, 2);
    assert.ok(r.arrive > 1, "未覆盖的项仍按 preset");
    const bad = t.resolveTempo(cfg({ preset: "calm", seam: 0 }));
    assert.ok(bad.seam > 0, "0 会把空拍变成硬切，必须回落");
    assert.equal(t.resolveTempo(cfg({ preset: "nope" })).preset, "normal");
  });

  it("scaleMs 按维度缩放，且永不为 0", () => {
    const c = cfg({ preset: "calm" });
    assert.ok(t.scaleMs(c, 150, "seam") > 150);
    assert.equal(t.scaleMs(cfg({}), 150, "seam"), 150);
    assert.ok(t.scaleMs(c, 150, "seam") >= 1);
    assert.ok(t.scaleMs(cfg({ preset: "lively" }), 200, "arrive") < 200);
  });
});
