"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { createTrayApi } = require("../../src/tray/index.js");
const dflt = require("../../src/assistant/defaults.json");

// 托盘菜单以 deps 注入 Electron 对象，测试只需最小桩：
// 这里要保的性质是「心情勾选读手动心情真源」，不是 Electron 本身。
function makeHarness() {
  const brief = {
    scene: "home", sceneLabel: "家", emotion: { key: "calm", label: "平静" },
    mood: { manual: null }, weather: null, pending: [],
  };
  let captured = [];
  const sceneCalls = [];
  const deps = {
    app: { getPath: () => "/tmp", getVersion: () => "0.0.0" },
    path,
    Menu: {
      buildFromTemplate: (tpl) => {
        captured = tpl;
        return { items: tpl, getMenuItemById: () => null, popup() {} };
      },
    },
    Tray: function Tray() {},
    nativeImage: {
      createFromPath: () => ({
        setTemplateImage() {}, getSize: () => ({ width: 1, height: 1 }), isEmpty: () => false,
      }),
    },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
    shell: { openPath() {}, showItemInFolder() {} },
    dialog: {},
    platform: {
      trayIconPath: () => null, windowSize: () => 128, alwaysOnTopLevel: () => "floating",
      getLoginItem: () => false, setLoginItem() {}, IS_MAC: true,
    },
    gateLog: () => {},
    saveState() {}, flushState() {}, makeTrayIcon: () => ({}),
    toastUser() {}, pushToPanel() {}, showPanel() {}, showPluginCenter() {},
    saveCapture: async () => null, resizePet() {}, pushSettings() {},
    getCfg: () => null, releaseGuard() {},
    BASE_SIZE: 128, LEAVE_ANIM_MS: 360, DEFAULT_SETTINGS: {}, STATE_LABEL: {}, isGateRun: true,
    settings: {},
    assistant: {
      settings: dflt.settings,
      setMood(m) { brief.mood.manual = m; },
      clearMood() { brief.mood.manual = null; },
      setScene(id) { brief.scene = id; sceneCalls.push(id); },
      clearScene() { brief.manual = false; }, setSetting() {},
      push() {}, refreshWeather() {},
    },
  };
  deps.lastBrief = brief;
  const sent = [];
  deps.win = {
    getBounds: () => ({ width: 128 }), isDestroyed: () => false, isVisible: () => true,
    webContents: { send: (...args) => sent.push(args) },
  };
  deps.tray = { isDestroyed: () => false, setContextMenu() {} };
  const api = createTrayApi(deps);
  const submenu = (label) => {
    const scan = (items) => {
      for (const it of items) {
        if (it.label === label) return it.submenu || [];
        if (it.submenu) {
          const hit = scan(it.submenu);
          if (hit) return hit;
        }
      }
      return null;
    };
    return scan(captured) || [];
  };
  const moodItems = () => submenu("设置我的心情");
  const sceneItems = () => submenu("切换场景").filter((it) => it.type === "radio");
  api.rebuildTray();
  return { api, brief, moodItems, sceneItems, sceneCalls, template: () => captured, sent, deps };
}

test("托盘心情勾选跟随 brief.mood.manual（派生 emotion.key 漂移时不丢勾选）", () => {
  const { api, moodItems } = makeHarness();
  assert.ok(moodItems().length > 0);
  assert.ok(moodItems().every((m) => !m.checked), "初始没有手动心情");

  // 派生情绪 key 一直是 calm，和中文心情标签不同；勾选不能依赖 emotion.key
  api.rebuildTray();
  assert.ok(moodItems().every((m) => !m.checked));
});

test("设置、切换、清除心情后重建托盘，勾选始终一致", () => {
  const { api, brief, moodItems, template } = makeHarness();

  const setViaTray = (label) => {
    const item = moodItems().find((m) => m.label === label);
    assert.ok(item, `缺少心情项 ${label}`);
    item.click();
    api.rebuildTray();          // 模拟重新打开托盘：整份菜单重建
  };

  setViaTray("很好");
  assert.equal((moodItems().find((m) => m.label === "很好") || {}).checked, true);
  assert.equal((moodItems().filter((m) => m.checked)).length, 1, "只勾一个");

  setViaTray("一般");
  assert.equal((moodItems().find((m) => m.label === "很好") || {}).checked, false);
  assert.equal((moodItems().find((m) => m.label === "一般") || {}).checked, true);
  assert.equal(brief.mood.manual, "一般");

  // 「回到自动情绪」走同一助理接口，重建后不应残留勾选
  const auto = (() => {
    let hit = null;
    const scan = (items) => items.forEach((it) => {
      if (it.label === "回到自动情绪") hit = it;
      if (it.submenu) scan(it.submenu);
    });
    scan(template());
    return hit;
  })();
  assert.ok(auto, "缺少回到自动情绪入口");
  auto.click();
  api.rebuildTray();
  assert.equal(brief.mood.manual, null);
  assert.ok(moodItems().every((m) => !m.checked));
});

test("右键菜单提供全部资料片动作，点击按目录 id 下发", () => {
  const { api, template, sent, deps } = makeHarness();
  deps.packHost = {
    extensions: [{
      id: "poseidon-dlc",
      manifest: { name: "海王 · 海底" },
      actions: { actions: [
        { id: "rapids", label: "激流勇进", states: ["rapids"] },
        { id: "beach", label: "沙滩城堡", states: ["beach"] },
      ] },
    }],
  };
  api.showPetContextMenu();
  const ext = template().find((it) => it.label === "资料片动作");
  assert.ok(ext, "缺少资料片动作入口");
  const sea = ext.submenu.find((it) => it.label === "海王");
  assert.ok(sea, "缺少资料片分组");
  assert.deepEqual(sea.submenu.map((it) => it.label), ["激流勇进", "沙滩城堡"]);
  sea.submenu[1].click();
  assert.deepEqual(sent.at(-1), ["pet:cmd", { type: "action", id: "beach", tone: "curious" }]);
});

test("场景勾选跟随 brief.scene，点击调用同一助理接口", () => {
  const { api, brief, sceneItems, sceneCalls } = makeHarness();
  const curEntry = Object.entries(dflt.scenes).find(([id]) => id === brief.scene);
  assert.ok(curEntry, "brief.scene 应能在默认场景表里找到");
  const cur = sceneItems().find((s) => s.label === curEntry[1].label);
  assert.ok(cur && cur.checked, "当前场景应有勾选");

  const other = Object.entries(dflt.scenes).find(([id]) => id !== brief.scene);
  const target = sceneItems().find((s) => s.label === other[1].label);
  assert.ok(target, "至少有两个场景可切换");
  target.click();
  api.rebuildTray();
  assert.equal(brief.scene, other[0], "同一接口写回 brief.scene");
  assert.deepEqual(sceneCalls, [other[0]]);
  assert.equal(sceneItems().find((s) => s.label === other[1].label).checked, true);
});
