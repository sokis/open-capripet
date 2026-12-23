"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { shouldRotateLog } = require("../../src/hostkit/util.js");

describe("shouldRotateLog", () => {
  it("不轮转：大小等于上限", () => {
    assert.equal(shouldRotateLog(1024, 1024), false);
  });

  it("轮转：超过上限 1 字节", () => {
    assert.equal(shouldRotateLog(1025, 1024), true);
  });

  it("不轮转：NaN 或 undefined", () => {
    assert.equal(shouldRotateLog(NaN, 1024), false);
    assert.equal(shouldRotateLog(undefined, 1024), false);
    assert.equal(shouldRotateLog(1024, NaN), false);
    assert.equal(shouldRotateLog(1024, undefined), false);
  });
});
