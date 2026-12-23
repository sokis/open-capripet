"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const hostWindow = require("../../src/host/window.js");
const { createPetWindow } = require("../../src/host/pet-window.js");

function make() {
  const win = {
    focusable: false, focused: false, blurred: 0,
    getBounds: () => ({ x: 10, y: 20, width: 128, height: 128 }),
    isDestroyed: () => false,
    setFocusable(value) { this.focusable = !!value; },
    isFocused() { return this.focused; },
    blur() { this.blurred += 1; this.focused = false; },
  };
  const petWindow = createPetWindow({
    hostWindow, pinOpenFrame: () => null, gateLog: () => {}, saveState: () => {},
    screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }) },
    BASE_SIZE: 128, getWin: () => win, getRingWindow: () => null,
    getViewportKind: () => "windowed", getPetState: () => "idle",
  });
  return { win, petWindow };
}

test("可交互气泡只打开窗口 focusable，不主动抢焦点；关闭后恢复", () => {
  const { win, petWindow } = make();
  assert.equal(petWindow.setBubbleFocusable(true), true);
  assert.equal(win.focusable, true);
  assert.equal(win.focused, false, "展示可交互气泡不能自己 focus 抢走用户正在打字的方向");
  win.focused = true;
  assert.equal(petWindow.setBubbleFocusable(false), false);
  assert.equal(win.focusable, false);
  assert.equal(win.blurred, 1, "用户已在气泡内聚焦时，关闭前先 blur");
});

test("强制收回 / reload 撤销 focusable", () => {
  const { win, petWindow } = make();
  petWindow.setBubbleFocusable(true);
  petWindow.forceCollapse("renderer-ready");
  assert.equal(win.focusable, false);
});
