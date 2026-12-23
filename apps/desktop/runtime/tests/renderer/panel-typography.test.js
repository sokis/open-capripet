"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(
  path.join(__dirname, "../../src/renderer/assistant.html"),
  "utf8",
);

// 12-03 评审：面板曾有 9–10.5px 正文，360 宽下不可读。字号只允许 5 档，11px 是硬下限。
describe("助理面板字号阶梯", () => {
  it("没有低于 11px 的硬编码字号（字号必须走变量）", () => {
    const sizes = [...html.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => Number(m[1]));
    assert.deepEqual(sizes, []);
  });

  it("font 简写不夹带小字号", () => {
    assert.equal(/font:\s*[\d.]/.test(html), false);
  });

  it("字号变量只有 11/12/13/15/19 五档", () => {
    const vars = [...html.matchAll(/--fs-[\w-]+:\s*([\d.]+)px/g)]
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b);
    assert.deepEqual(vars, [11, 12, 13, 15, 19]);
  });
});
