"use strict";
// 顶部状态条默认只露摘要；箭头必须真的展开/收起来源与置信度。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DIR = path.join(__dirname, "../../src/renderer");
const SRC = fs.readFileSync(path.join(DIR, "panel-status.js"), "utf8");

function makeEl() {
  const classes = new Set();
  return {
    attrs: {},
    title: "",
    classList: {
      contains: (c) => classes.has(c),
      toggle: (c) => { if (classes.has(c)) { classes.delete(c); return false; } classes.add(c); return true; },
    },
    setAttribute(key, value) { this.attrs[key] = String(value); },
    addEventListener(type, fn) { if (type === "click") this.click = fn; },
  };
}

describe("面板顶部状态条", () => {
  it("状态箭头可在摘要与详情之间切换，并同步 aria-expanded", () => {
    const chips = makeEl();
    const toggle = makeEl();
    const document = { getElementById: (id) => (id === "chips" ? chips : toggle) };
    vm.runInNewContext(SRC, { document });
    assert.equal(toggle.attrs["aria-expanded"], "false");
    assert.equal(chips.classList.contains("open"), false);
    toggle.click();
    assert.equal(chips.classList.contains("open"), true);
    assert.equal(toggle.attrs["aria-expanded"], "true");
    toggle.click();
    assert.equal(chips.classList.contains("open"), false);
    assert.equal(toggle.attrs["aria-expanded"], "false");
  });

  it("面板接入状态切换脚本，默认只显示摘要", () => {
    const html = fs.readFileSync(path.join(DIR, "assistant.html"), "utf8");
    assert.match(html, /id="status-toggle"/);
    assert.match(html, /src="\.\/panel-status\.js"/);
    assert.match(html, /#chips\.open \.chip \.x/);
  });
});
