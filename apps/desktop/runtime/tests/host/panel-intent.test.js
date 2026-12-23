"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPanelApi, normalizePanelIntent } = require("../../src/host/panel.js");

function make() {
  const pushed = [];
  const calls = { inactive: 0, show: 0, focus: 0, appFocus: 0, collapse: [] };
  const panelWin = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 400, height: 600 }),
    setPosition: () => {},
    showInactive: () => { calls.inactive += 1; },
    show: () => { calls.show += 1; },
    focus: () => { calls.focus += 1; },
  };
  const deps = {
    app: { focus: () => { calls.appFocus += 1; } },
    path: require("node:path"), gateLog: () => {}, BrowserWindow: function () {},
    screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1728, height: 1117 } }) },
    watchRenderer: () => {}, pushToPanel: (channel, payload) => pushed.push({ channel, payload }),
    chatBeat: () => {}, closeRingFromHost: () => {}, forceBubbleCollapse: (reason) => calls.collapse.push(reason),
    getPetRect: () => ({ x: 800, y: 500, width: 128, height: 128 }),
    win: {}, panelWin, panelReady: false, userData: null,
  };
  return { api: createPanelApi(deps), deps, pushed, calls };
}

test("面板意图只接受受控字段，renderer 额外 target 不会进入载荷", () => {
  assert.deepEqual(normalizePanelIntent({ view: "care", messageId: "c1", focusInput: true, target: "https://evil" }), {
    view: "care", messageId: "c1", focusInput: true,
  });
  assert.equal(normalizePanelIntent({ view: "https://evil" }), null);
  assert.equal(normalizePanelIntent({}), null);
});

test("继续对话在真实 ready 前保留意图，ready 后一次冲洗并聚焦面板", () => {
  const { api, deps, pushed, calls } = make();
  const result = api.showPanelIntent({ view: "care", messageId: "c9", focusInput: true });
  assert.equal(result.ok, true);
  assert.equal(calls.inactive, 1);
  assert.equal(calls.show, 1);
  assert.equal(calls.focus, 1);
  assert.equal(calls.appFocus, 1);
  assert.deepEqual(calls.collapse, ["panel"]);
  assert.equal(pushed.some((item) => item.channel === "assistant:view"), false);

  deps.panelReady = true;
  api.ready();
  api.ready();
  const intents = pushed.filter((item) => item.channel === "assistant:view");
  assert.deepEqual(intents, [{ channel: "assistant:view", payload: { view: "care", messageId: "c9", focusInput: true } }]);
});

test("看全文保持 showInactive，不主动聚焦窗口", () => {
  const { api, deps, pushed, calls } = make();
  deps.panelReady = true;
  api.showPanelIntent({ view: "care", messageId: "c10", focusInput: false });
  assert.equal(calls.inactive, 1);
  assert.equal(calls.show, 0);
  assert.equal(calls.focus, 0);
  assert.equal(calls.appFocus, 0);
  assert.equal(pushed.find((item) => item.channel === "assistant:view").payload.focusInput, false);
});

test("非法导航不会打开面板或留下待发送意图", () => {
  const { api, pushed, calls } = make();
  assert.equal(api.showPanelIntent({ view: "javascript:alert(1)" }).ok, false);
  assert.equal(calls.inactive, 0);
  assert.equal(pushed.length, 0);
});

test("加载开始使旧 ready 失效，finish 不覆盖先到达的新 ready", () => {
  const { deps } = make();
  const listeners = new Map();
  const wc = {
    on: (name, fn) => listeners.set(name, fn),
    send: () => {},
    session: { setPermissionRequestHandler: () => {} },
  };
  const fakeWin = {
    webContents: wc, isDestroyed: () => false,
    on: () => {}, loadFile: () => {}, setAlwaysOnTop: () => {}, setVisibleOnAllWorkspaces: () => {},
  };
  deps.panelWin = null;
  deps.BrowserWindow = function () { return fakeWin; };
  const api = createPanelApi(deps);
  api.createPanel();
  deps.panelReady = true;
  listeners.get("did-start-loading")();
  assert.equal(deps.panelReady, false, "重载开始时旧渲染器必须失效");
  deps.panelReady = true; // assistant.js 的 IPC ready 先于 did-finish-load 到达
  listeners.get("did-finish-load")();
  assert.equal(deps.panelReady, true);
});
