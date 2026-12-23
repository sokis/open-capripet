"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(
  path.join(__dirname, "../../src/renderer/assistant.html"),
  "utf8",
);

// 12-03 评审：面板曾散落 21 个 hex + 41 个 rgba。结构性色值只允许以 token 形式出现。
describe("助理面板视觉 token", () => {
  it("结构性 RGB 不再硬编码，统一走三元组变量", () => {
    for (const raw of ["rgba(47,127,208", "rgba(120,158,205", "rgba(16,36,64", "rgba(20,40,70"]) {
      assert.equal(html.includes(raw), false, `仍存在硬编码色值 ${raw}`);
    }
    for (const rgb of ["--accent-rgb", "--line-rgb", "--dark-rgb"]) {
      assert.ok(html.includes(`${rgb}:`), `缺少 ${rgb} 定义`);
    }
  });

  it("状态色 token 只定义一次，使用处走 var()", () => {
    for (const [name, value] of [
      ["--off", "#cbd7e6"], ["--danger", "#c24848"], ["--ok", "#2f7d5a"],
      ["--warn", "#b45a3a"], ["--hot", "#e2704a"], ["--dot", "#7fa8d8"],
    ]) {
      const count = html.split(value).length - 1;
      assert.equal(count, 1, `${name} 的色值 ${value} 应只出现在定义处`);
    }
  });
});
