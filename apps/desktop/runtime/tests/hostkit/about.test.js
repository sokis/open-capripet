"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { aboutInfo, aboutText, showAbout } = require("../../src/hostkit/about.js");

const fakeApp = {
  getVersion: () => "1.1.0",
  getPath: (key) => key === "userData" ? "/tmp/xiaojie-data" : "",
};
const fakePackHost = {
  info: () => ({ packId: "capricorn", packName: "小羯" }),
};
const versions = { electron: "35.0.0", chrome: "134.0.0", node: "22.0.0" };

describe("关于小羯", () => {
  it("collects product, version, pack, runtime and data dir", () => {
    const info = aboutInfo({ app: fakeApp, packHost: fakePackHost, versions });
    assert.equal(info.name, "小羯桌宠");
    assert.equal(info.version, "1.1.0");
    assert.equal(info.packId, "capricorn");
    assert.equal(info.packName, "小羯");
    assert.equal(info.dataDir, "/tmp/xiaojie-data");
    assert.match(info.tagline, /菜单栏桌宠/);
    assert.ok(info.electron && info.chrome && info.node);
  });

  it("renders readable detail text including pack/runtime/data dir", () => {
    const text = aboutText(aboutInfo({ app: fakeApp, packHost: fakePackHost, versions }));
    assert.match(text, /小羯桌宠|摩羯座科技小羊/);
    assert.match(text, /当前宠物包：小羯 \(capricorn\)/);
    assert.match(text, /Electron \d+/);
    assert.match(text, /数据目录：\/tmp\/xiaojie-data/);
    assert.match(text, /本机优先/);
  });

  it("opens the native dialog and can open the data dir from the second button", async () => {
    let dialog = null;
    let opened = null;
    const r = await showAbout({
      app: fakeApp,
      packHost: fakePackHost,
      versions,
      shell: { openPath: async (p) => { opened = p; return ""; } },
      dialog: {
        showMessageBox: async (opts) => { dialog = opts; return { response: 1 }; },
      },
    });
    assert.equal(r.ok, true);
    assert.equal(dialog.title, "关于小羯");
    assert.equal(dialog.message, "小羯桌宠 v1.1.0");
    assert.deepEqual(dialog.buttons, ["好", "打开数据目录"]);
    assert.equal(opened, "/tmp/xiaojie-data");
  });

  it("passes the generated app icon to the native dialog (about-icon.png)", async () => {
    let dialog = null;
    const iconPath = path.join(__dirname, "../../src/renderer/assets/about-icon.png");
    assert.ok(fs.existsSync(iconPath), "缺少关于页图标 src/renderer/assets/about-icon.png");
    const png = fs.readFileSync(iconPath);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), 256);
    assert.equal(png.readUInt32BE(20), 256);

    const fakeIcon = { path: iconPath, isEmpty: () => false };
    const r = await showAbout({
      app: fakeApp,
      packHost: fakePackHost,
      versions,
      dialog: { showMessageBox: async (opts) => { dialog = opts; return { response: 0 }; } },
      nativeImage: {
        createFromPath: (p) => {
          assert.equal(p, iconPath, "应读取打包时生成的关于页图标");
          return fakeIcon;
        },
      },
    });
    assert.equal(r.ok, true);
    assert.equal(dialog.icon, fakeIcon, "关于对话框应显式带 icon，避免系统缓存旧图标");
  });

  it("omits icon when no readable nativeImage is available", async () => {
    let dialog = null;
    await showAbout({
      app: fakeApp,
      packHost: fakePackHost,
      versions,
      dialog: { showMessageBox: async (opts) => { dialog = opts; return { response: 0 }; } },
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    });
    assert.equal("icon" in dialog, false);
  });
});
