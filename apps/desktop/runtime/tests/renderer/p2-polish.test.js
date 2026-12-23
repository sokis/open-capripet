"use strict";
// P2 体验尾项：状态条收成一行、天气可直达、示例日程有标注、发现页/插件贡献文案不误读。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const R = path.join(__dirname, "../../src/renderer");
const read = (f) => fs.readFileSync(path.join(R, f), "utf8");

describe("P2 尾项：状态条 / 天气 / 示例 / 文案", () => {
  it("UX-07：首行只留主状态，气泡暂停解释与行为调节进 tooltip", () => {
    const panel = read("assistant.js");
    assert.match(panel, /b\.bubblePaused \? `暂停了闲聊气泡 · \$\{baseHint \|\| '提醒照常'\}` :/, "气泡暂停首行应只留主状态");
    assert.match(panel, /const hintDetail = \[b\.bubblePaused \? '当前情境暂停了闲聊气泡，提醒和插件动作仍会冒泡' : '', envText \? `行为调节：\$\{envText\}` : ''\]/, "完整解释和行为调节应进 tooltip 细节");
    assert.match(panel, /hintEl\.title = \[hintText, hintDetail\]\.filter\(Boolean\)\.join\(' · '\)/);
    assert.doesNotMatch(panel, /hintText \+= ` · 行为调节/, "行为调节不应再拼进可见首行");
  });

  it("UX-09：天气暂不可用可点击直达 设置 › 高级 › 天气位置", () => {
    const html = read("assistant.html");
    const panel = read("assistant.js");
    const views = read("panel-views.js");
    assert.match(html, /<button type="button" class="chip chip-btn" id="chip-weather" data-cmd="open-weather" title="打开天气位置设置">/);
    assert.match(html, /\.chip\.chip-btn \{[^}]*cursor: pointer/);
    assert.match(panel, /'暂不可用 ›'/);
    assert.match(panel, /点此去设置天气位置/);
    assert.match(panel, /case 'open-weather': panelViews\.openWeather\(\); break;/);
    assert.match(views, /function openWeather\(\) \{ pendingLocationOpen = true; S\.view = 'settings'; S\.subs\.settings = 'advanced'; render\(\); \}/);
    assert.match(views, /if \(pendingLocationOpen\) \{ foldOpen\.location = true; pendingLocationOpen = false; \}/);
  });

  it("UX-08：默认示例日程有「示例」标注，用户新增日程不受影响", () => {
    const panel = read("assistant.js");
    const html = read("assistant.html");
    const defaults = JSON.parse(fs.readFileSync(path.join(__dirname, "../../src/assistant/defaults.json"), "utf8"));
    assert.ok(defaults.events.some((e) => e.id === "demo-standup") && defaults.events.some((e) => e.id === "demo-focus"));
    assert.match(panel, /\/\^demo-\/\.test\(String\(e\.id \|\| ''\)\) \? ' <span class="sample-tag" title="随包示例日程，可删除">示例<\/span>' : ''/);
    assert.match(html, /\.item h3 \.sample-tag \{[^}]*font-size: var\(--fs-aux\)/);
    const core = fs.readFileSync(path.join(__dirname, "../../src/assistant/index.js"), "utf8");
    assert.match(core, /id: `evt-\$\{Date\.now\(\)\.toString\(36\)\}/, "用户新增日程仍是 evt- 前缀，不会被标示例");
  });

  it("UX-09：发现页写清「N 项能力（M 项可选）」；插件贡献标注为开发者向", () => {
    const discover = read("panel-discover.js");
    const activity = read("panel-activity.js");
    assert.match(discover, /\$\{catalog\.entries\.length\} 项能力\$\{toggleable\.length \? `（\$\{toggleable\.length\} 项可选）` : ''\}/);
    assert.match(discover, /已开启 \$\{enabledToggleable\}\/\$\{toggleable\.length\}/);
    assert.match(activity, /插件贡献<span class="ghint">开发者 · 只读索引<\/span>/);
  });
});
