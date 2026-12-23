"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { firstSentence } = require("../../src/chat/summary.js");

describe("头顶摘要", () => {
  it("取首个句末标点之前", () => {
    assert.equal(firstSentence("好的。明天见。"), "好的。");
    assert.equal(firstSentence("Sure! Next step."), "Sure!");
    assert.equal(firstSentence("第一句？第二句。"), "第一句？");
  });

  it("没有标点时按 40 字截断，空文本返回空", () => {
    const long = "一".repeat(60);
    assert.equal(firstSentence(long), `${"一".repeat(40)}…`);
    assert.equal(firstSentence("短句"), "短句");
    assert.equal(firstSentence("   "), "");
  });

  it("头顶摘要不包含硬换行（自动多行换行仍保留完整文本）", () => {
    assert.equal(firstSentence("第一行\n第二行。"), "第一行 第二行。");
  });
});
