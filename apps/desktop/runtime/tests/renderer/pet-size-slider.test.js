"use strict";
// 尺寸滑块：范围 96–600，拖动必须真的发送连续尺寸并同步读数/预设高亮。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DIR = path.join(__dirname, "../../src/renderer");
const PACKS = fs.readFileSync(path.join(DIR, "panel-packs.js"), "utf8");
const VIEWS = fs.readFileSync(path.join(DIR, "panel-views.js"), "utf8");

function load() {
  const listeners = {};
  const calls = [];
  const output = { textContent: "" };
  const pills = [96, 128, 160, 600].map((id) => {
    const set = new Set(id === 128 ? ["pill", "on"] : ["pill"]);
    return {
      dataset: { id: String(id) },
      attrs: {},
      classList: {
        contains: (c) => set.has(c),
        toggle: (c, on) => { if (on) set.add(c); else set.delete(c); return on; },
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
    };
  });
  const document = {
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    getElementById: (id) => (id === "pet-size-value" ? output : null),
    querySelectorAll: (sel) => (sel === '[data-cmd="pet-size"]' ? pills : []),
  };
  const unlock = { clicked: 0, click() { this.clicked += 1; } };
  document.querySelector = (sel) => (sel === '[data-cmd="pet-size-unlock"]' ? unlock : null);
  const window = { petAPI: { setSize: (v) => calls.push(v) } };
  vm.runInNewContext(PACKS, { window, document });
  return { listeners, calls, output, pills, unlock };
}

function input(value) {
  const el = { value: String(value), attrs: {}, classList: { contains: (c) => c === "size-range" },
    setAttribute(k, v) { this.attrs[k] = String(v); } };
  return { target: el };
}

describe("宠物尺寸滑块", () => {
  it("拖动时更新读数与预设高亮，发送连续的非预设值", () => {
    const { listeners, calls, output, pills } = load();
    listeners.input[0](input(137));
    assert.equal(output.textContent, "137 px");
    assert.deepEqual(calls, [137]);
    assert.ok(pills.every((p) => !p.classList.contains("on")), "非预设值不应误高亮某个预设");
    assert.equal(pills[1].attrs["aria-pressed"], "false");
  });

  it("change 补发最终值并高亮对应预设；越界值夹回 96–600", () => {
    const { listeners, calls, output, pills } = load();
    listeners.input[0](input(137));
    listeners.change[0](input(128));
    assert.deepEqual(calls, [137, 128]);
    assert.ok(pills[1].classList.contains("on"));
    assert.equal(pills[1].attrs["aria-pressed"], "true");
    listeners.change[0](input(999));
    assert.equal(calls.at(-1), 600);
    assert.equal(output.textContent, "600 px");
    assert.ok(pills[3].classList.contains("on"));
    assert.equal(pills[3].attrs["aria-pressed"], "true");
  });

  it("面板有 96–600 的范围输入，并保留四个快捷预设", () => {
    assert.match(VIEWS, /id="pet-size-range"[^>]*data-unlimited="\$\{unlimited \? '1' : '0'\}" min="96" max="\$\{unlimited \? 4096 : 600\}" step="1" value="\$\{curW\}"/);
    assert.match(VIEWS, /id="pet-size-value"/);
    assert.match(VIEWS, /\[\[96, '小 96'\], \[128, '中 128'\], \[160, '大 160'\], \[600, '超大 600'\]\]/);
    assert.match(VIEWS, /id="pet-size-any"/);
    assert.match(VIEWS, /data-cmd="pet-size-apply"/);
    assert.match(VIEWS, /data-cmd="pet-size-lock"/);
  });

  it("连续点滑块 10 次才触发隐藏解锁；解锁后滑块不再夹在 600", () => {
    const { listeners, calls, output, unlock } = load();
    const range = { dataset: { unlimited: "0" } };
    const down = { target: { closest: (sel) => (sel === "#pet-size-range" ? range : null) } };
    for (let i = 0; i < 9; i++) listeners.pointerdown[0](down);
    assert.equal(unlock.clicked, 0, "第 9 次不应解锁");
    listeners.pointerdown[0](down);
    assert.equal(unlock.clicked, 1, "第 10 次应触发解锁");
    const ev = input(900);
    ev.target.dataset = { unlimited: "1" };
    listeners.change[0](ev);
    assert.equal(calls.at(-1), 900);
    assert.equal(output.textContent, "900 px");
    // 已解锁时继续点滑块不重复触发解锁
    range.dataset.unlimited = "1";
    listeners.pointerdown[0](down);
    assert.equal(unlock.clicked, 1);
  });
});
