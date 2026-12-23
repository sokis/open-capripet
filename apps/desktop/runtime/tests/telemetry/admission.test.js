"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAdmission } = require("../../src/telemetry/admission.js");

test("off 档直接拒绝，不计数丢弃", () => {
  const a = createAdmission();
  assert.equal(a.take("ui", "off", 1000), false);
  assert.deepEqual(a.counters().dropped, {});
});

test("normal 档：每域与全局令牌桶都会丢弃超额", () => {
  const a = createAdmission();
  const now = 1_000_000;
  let kept = 0;
  for (let i = 0; i < 100; i++) if (a.take("ui", "normal", now + i)) kept += 1;
  assert.ok(kept <= 20, `kept=${kept}`);
  assert.ok(a.counters().dropped.ui > 0);
});

test("debug 档上限高于 normal", () => {
  const a = createAdmission();
  const now = 2_000_000;
  let kept = 0;
  for (let i = 0; i < 300; i++) if (a.take("plugin", "debug", now + i)) kept += 1;
  assert.ok(kept > 20, `debug kept=${kept}`);
  assert.ok(kept <= 100);
});
