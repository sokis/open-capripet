"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { PET_SETTING_KEYS } = require("../../src/hostkit/pet-settings.js");

const SRC = path.join(__dirname, "../../src");
const REPO = path.join(__dirname, "../../../../..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle(n = 6) { for (let i = 0; i < n; i += 1) await tick(); }

describe("panel/tray settings parity", () => {
  const views = read("renderer/panel-views.js");
  const packs = read("renderer/panel-packs.js");
  const assistant = read("renderer/assistant.js");
  const tray = read("tray/index.js");
  const feature = read("renderer/feature-map.js");
  const html = read("renderer/assistant.html");

  it("every pet setting has a control in the assistant panel", () => {
    for (const key of PET_SETTING_KEYS) {
      assert.ok(views.includes(`'${key}'`) || views.includes(`"${key}"`), `${key} missing in panel`);
    }
    for (const key of ["reminders", "weather", "notifications", "systemNotify", "autoScene", "frontmostApp", "webhook", "mail"]) {
      assert.ok(views.includes(`'${key}'`) || views.includes(`"${key}"`), `${key} missing in panel`);
    }
    assert.match(views, /data-cmd="login-toggle"/, "开机自启 missing in panel");
    assert.match(views, /data-cmd="open-data-dir"/, "打开数据目录 missing in panel");
    assert.match(views, /data-cmd="save-capture"/, "保存当前画面 missing in panel");
    assert.match(views, /data-cmd="about"/, "关于小羯 missing in panel");
    assert.match(packs, /cmd === ['"]about['"]/, "关于小羯 command handler missing");
    assert.match(feature, /id: "about"/, "关于小羯 missing in feature map");
    assert.match(tray, /label: "关于小羯…"/, "关于小羯 missing in tray");
  });

  it("panel controls have command handlers and panel-only pack controls are wired", () => {
    for (const cmd of ["env-manual", "env-toggle", "pack-language", "pet-size", "save-capture", "open-data-dir", "login-toggle"]) {
      assert.match(views, new RegExp(`data-cmd="${cmd}"`), `${cmd} missing in view`);
      assert.match(packs, new RegExp(`cmd === ['"]${cmd}['"]`), `${cmd} missing handler`);
    }
    for (const cmd of ["scene", "auto-scene"]) {
      assert.match(views, new RegExp(`data-cmd="${cmd}"`), `${cmd} missing in view`);
      assert.match(assistant, new RegExp(`case ['"]${cmd}['"]`), `${cmd} missing handler`);
    }
  });

  it("tray is grouped into second-level menus instead of a 30-row flat list", () => {
    for (const group of ["宠物", "场景化助理", "外观与互动", "系统与数据", "插件"]) {
      assert.ok(tray.includes(`label: "${group}", submenu:`), `${group} group missing`);
    }
    assert.match(tray, /label: "宠物", submenu: packItems/);
    assert.match(tray, /label: "外观与互动", submenu: appearanceItems/);
    assert.match(tray, /label: "系统与数据", submenu: systemItems/);
    // 关键开关不能再铺在顶层：只在分组数组里定义一次。
    assert.equal((tray.match(/pToggle\("窗口置顶"/g) || []).length, 1);
    assert.equal((tray.match(/pToggle\("鼠标穿透/g) || []).length, 1);
    assert.equal((tray.match(/pToggle\("显示状态数值/g) || []).length, 1);
    // 默认关闭的助理开关必须显式 offByDefault，别把未开启显示成已勾选。
    assert.match(tray, /aToggle\("本地通知接口（webhook）", "webhook", \{ offByDefault: true \}\)/);
    assert.match(tray, /aToggle\("Mail\.app 未读轮询", "mail", \{ offByDefault: true \}\)/);
  });

  it("pet pack list uses a responsive card grid with active first and an import tile", () => {
    assert.match(views, /pack-grid/);
    assert.match(views, /pack-card/);
    assert.match(views, /sort\(\(a, b\) => Number\(!!b\.active\) - Number\(!!a\.active\)\)/);
    assert.match(views, /data-cmd="pack-switch"/);
    assert.match(views, /data-cmd="pack-import"/);
    assert.match(html, /\.pack-grid\s*\{[^}]*display:\s*grid/);
    // 2 列起步；拉宽到 600/800/1000 才升 3/4/5 列，避免窄 3 列里 4 字名被「使用中」挤成省略号。
    assert.match(html, /\.pack-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(html, /@media \(min-width: 600px\) \{ \.pack-grid \{ grid-template-columns: repeat\(3,/);
    assert.match(html, /@media \(min-width: 800px\) \{ \.pack-grid \{ grid-template-columns: repeat\(4,/);
    assert.match(html, /@media \(max-width: 399px\)/);
    assert.match(html, /\.pack-card\.is-active/);
    assert.match(html, /\.pack-card\.pack-add/);
  });

  it("pet pack cards show real idle-frame portraits with initial-letter fallback", () => {
    assert.match(views, /window\.PanelPortraits/);
    assert.match(views, /pack-ava has-art/);
    assert.match(views, /--tint:\$\{portrait\.tint\}/);
    assert.match(views, /pack-info/);
    assert.match(views, /pack-title/);
    // 头像未就绪/失败时仍回退到首字色块，不能出现空白卡片。
    assert.match(views, /initialOf\(name\)/);
    assert.match(html, /\.pack-ava\.has-art\s*\{/);
    assert.match(html, /\.pack-ava\.has-art img/);
    assert.match(html, /\.pack-info\s*\{/);
    // 头像脚本必须在 renderPacks 之前加载；协议地址只出现在 panel-portraits.js。
    assert.ok(html.indexOf("./panel-portraits.js") > 0);
    assert.ok(html.indexOf("./panel-portraits.js") < html.indexOf("./panel-views.js"));
    assert.match(read("renderer/panel-portraits.js"), /petpack:\/\/icon\//);
    assert.doesNotMatch(views, /petpack:\/\/icon/);
  });

  it("panel header uses the generated 小羯 head emblem instead of the old inline glyph", () => {
    assert.match(html, /<img class="mark" src="\.\/assets\/brand\.png"/);
    assert.doesNotMatch(html, /class="mark"[^>]*viewBox=/);
    const brand = fs.readFileSync(path.join(SRC, "renderer/assets/brand.png"));
    assert.equal(brand.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "brand.png 应为 PNG");
    assert.equal(brand.readUInt32BE(16), 176);
    assert.equal(brand.readUInt32BE(20), 116);
    // 徽标与图标共用同一张 idle 源帧：构建时重生成并写入 .app，避免徽标和图标各自漂移。
    const build = fs.readFileSync(path.join(REPO, "tools/build/build_app.py"), "utf8");
    assert.match(build, /def render_brand_image/);
    assert.match(build, /write_brand_asset\(app_dir/);
    assert.match(build, /ICON_CHAR_RATIO\s*=\s*0\.84/);
    assert.match(build, /ICON_MIN_CHAR_RATIO\s*=\s*0\.75/);
    assert.match(build, /if coverage < ICON_MIN_CHAR_RATIO/);
  });

  it("关于小羯 uses the brand logo in-panel and the generated app icon in the native dialog", () => {
    assert.match(views, /class="about-brand"/);
    assert.match(views, /class="about-logo" src="\.\/assets\/brand\.png"/);
    assert.match(html, /\.about-brand\s*\{/);
    assert.match(html, /\.about-brand \.about-logo/);
    const aboutIcon = fs.readFileSync(path.join(SRC, "renderer/assets/about-icon.png"));
    assert.equal(aboutIcon.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "about-icon.png 应为 PNG");
    assert.equal(aboutIcon.readUInt32BE(16), 256);
    assert.equal(aboutIcon.readUInt32BE(20), 256);
    const build = fs.readFileSync(path.join(REPO, "tools/build/build_app.py"), "utf8");
    assert.match(build, /write_about_icon\(app_dir/);
    const about = read("hostkit/about.js");
    assert.match(about, /renderer", "assets", "about-icon\.png"/);
    assert.match(about, /\.\.\.\(icon \? \{ icon \} : \{\}\)/);
  });
});

describe("设置 › 通用：数据与恢复折叠 + 提醒规则文案", () => {
  // 用极小假 DOM 跑真实 renderer 脚本（不装 jsdom），行为断言优先于源码 regex。
  function makePanelViewsHarness() {
    const viewsSource = fs.readFileSync(path.join(SRC, "renderer/panel-views.js"), "utf8");
    const settingsEl = { innerHTML: "" };
    const dataRoot = { id: "data-inner" };
    let foldOpen = null; // null = 旧 DOM 里还没有折叠区（首次渲染）
    const panels = {
      "#view-settings": { contains: () => false },
      "#settings-inner": settingsEl,
      "#data-inner": dataRoot,
    };
    const document = {
      querySelector(sel) {
        if (sel === '#settings-inner details[data-fold="settings-data"]') {
          return foldOpen == null ? null : { open: foldOpen };
        }
        return panels[sel] || null;
      },
      querySelectorAll: () => [],
    };
    const dataRoots = [];
    const window = { PanelData: { render: (el) => dataRoots.push(el) } };
    const S = {
      view: "settings", subs: { settings: "general" },
      brief: { settings: {}, scenes: [], sceneLabel: "工作", manual: false },
      packInfo: { identity: {} }, petSettings: {}, plugins: [], about: {}, loginItem: false,
    };
    const esc = (x) => String(x == null ? "" : x).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    vm.runInNewContext(viewsSource, { window, document });
    const panelViews = window.createPanelViews({
      S, $: (sel) => document.querySelector(sel), esc, viewBusy: () => false, setView: () => {}, render: () => {},
    });
    return { panelViews, settingsEl, dataRoots, dataRoot, S, setFoldOpen: (v) => { foldOpen = v; } };
  }

  it("数据与恢复默认折叠，仍保留 #data-inner / 两个动作按钮 / PanelData.render，展开态跨重绘保持", () => {
    const html = read("renderer/assistant.html");
    // 折叠实现：用 display:none 收起内容，折叠时 #data-inner 的 innerText 仍退回 textContent
    // （原生 closed details 的 content-visibility 会让 innerText 变空，--gate-w3 的 w3-data-ui 依赖它）。
    assert.match(html, /\.settings-data::details-content\s*\{[^}]*content-visibility:\s*visible/);
    assert.match(html, /\.settings-data:not\(\[open\]\)\s*>\s*:not\(summary\)\s*\{[^}]*display:\s*none/);

    const h = makePanelViewsHarness();
    h.panelViews.renderSettings();
    const first = h.settingsEl.innerHTML;
    assert.match(first, /<details class="fold settings-data" data-fold="settings-data">/, "默认应折叠（无 open）");
    assert.match(first, /<summary><span class="fold-title">数据与恢复<\/span><span class="fold-hint">备份 \/ 导入 \/ 按域清理<\/span><\/summary>/);
    const dataSrc = read("renderer/panel-data.js");
    assert.match(dataSrc, /<div class="ghead">备份与导入<span class="ghint">本机 · 不含密钥与聊天原文<\/span><\/div>/, "展开后的内层标题不应再叫「数据与恢复」");
    assert.equal((dataSrc.match(/<div class="ghead">数据与恢复/g) || []).length, 0, "数据区展开后不能与 summary 同名双标题");
    const foldStart = first.indexOf('data-fold="settings-data"');
    for (const hook of ['id="data-inner"', 'data-cmd="save-capture"', 'data-cmd="open-data-dir"']) {
      assert.ok(first.indexOf(hook) > foldStart, `${hook} 应在数据折叠区内`);
    }
    assert.equal(h.dataRoots.length, 1, "PanelData.render 仍要拿到 #data-inner 根");
    assert.equal(h.dataRoots[0], h.dataRoot);

    // 用户展开后切换一个设置（整页重绘）→ 折叠区保持展开，不把用户刚展开的内容收起。
    h.setFoldOpen(true);
    h.S.brief.settings.reminders = false;
    h.panelViews.renderSettings();
    const second = h.settingsEl.innerHTML;
    assert.notEqual(second, first, "设置变化应触发重绘");
    assert.match(second, /<details class="fold settings-data" data-fold="settings-data" open>/);
    assert.equal(h.dataRoots.length, 2);

    // 用户收起后再次重绘 → 回到折叠，不会永远记住打开。
    h.setFoldOpen(false);
    h.S.brief.settings.weather = false;
    h.panelViews.renderSettings();
    assert.match(h.settingsEl.innerHTML, /<details class="fold settings-data" data-fold="settings-data">/);
    assert.equal(h.dataRoots.length, 3);
  });

  function renderRules(rules) {
    const source = fs.readFileSync(path.join(SRC, "renderer/panel-rules.js"), "utf8");
    const el = { innerHTML: "" };
    const document = {
      addEventListener: () => {},
      querySelector: (sel) => (sel === "#rules-inner" ? el : null),
    };
    const window = {
      petAPI: {
        assistantRules: async (action) => (action === "list" ? { ok: true, rules, defaults: [] } : { ok: true, rules }),
      },
    };
    vm.runInNewContext(source, { window, document });
    window.PanelRules.render(el);
    return { load: async () => { await settle(); return el.innerHTML; } };
  }

  it("规则行不重复「每天」、场景显示中文 label，表单 #rule-scene 补齐 7 个场景", async () => {
    const rules = [
      { id: "u-at", title: "喝水", at: "15:30", days: [], scene: "*", body: "该喝水了" },
      { id: "u-at-days", title: "周报", at: "17:30", days: [1, 3, 5], scene: "work" },
      { id: "u-every", title: "起身", everyMin: 60, days: [], scene: "leisure" },
      { id: "u-every-days", title: "站会", everyMin: 90, days: [2, 4], scene: "social" },
      { id: "u-home", title: "到家", at: "19:00", days: [], scene: "home" },
      { id: "u-out", title: "出门", at: "08:00", days: [], scene: "out" },
      { id: "u-rest", title: "睡前", at: "23:00", days: [], scene: "rest" },
    ];
    const html = await renderRules(rules).load();
    const rowOf = (id) => {
      const start = html.indexOf(`data-rule-id="${id}"`);
      assert.ok(start >= 0, `缺少规则行 ${id}`);
      const next = html.indexOf('data-rule-id="', start + 1);
      return html.slice(start, next < 0 ? html.length : next);
    };
    const descOf = (id) => {
      const m = rowOf(id).match(/<div class="desc">([\s\S]*?)<\/div>/);
      assert.ok(m, `缺少规则描述 ${id}`);
      return m[1];
    };

    assert.equal(descOf("u-at"), "每天 15:30 · 任意场景 · 该喝水了");
    assert.equal((descOf("u-at").match(/每天/g) || []).length, 1, "at 规则不能再出现两个「每天」");
    assert.equal(descOf("u-at-days"), "17:30 · 周一三五 · 工作");
    assert.equal(descOf("u-every"), "每 60 分钟 · 每天 · 娱乐");
    assert.equal(descOf("u-every-days"), "每 90 分钟 · 周二四 · 交流沟通");
    assert.equal(descOf("u-home"), "每天 19:00 · 在家");
    assert.equal(descOf("u-out"), "每天 08:00 · 外出");
    assert.equal(descOf("u-rest"), "每天 23:00 · 休息");
    // 场景列不再把内部 id 直接露给用户。
    for (const raw of ["work", "home", "out", "leisure", "social", "rest"]) {
      assert.equal(html.includes(`· ${raw}`), false, `规则行不应显示原始场景 id：${raw}`);
    }

    const sel = html.match(/<select id="rule-scene"[\s\S]*?<\/select>/);
    assert.ok(sel, "缺少 #rule-scene 表单控件");
    const options = [...sel[0].matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)].map((m) => `${m[1]}:${m[2]}`);
    assert.deepEqual(options, [
      "*:任意", "work:工作", "home:在家", "out:外出", "leisure:娱乐", "social:交流沟通", "rest:休息",
    ]);
    assert.match(sel[0], /<option value="\*" selected>任意<\/option>/);
  });
});
