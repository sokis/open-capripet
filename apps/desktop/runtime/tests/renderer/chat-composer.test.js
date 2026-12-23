"use strict";
// 聊天输入区（底部）按主流 AI Sender 模式：左侧「+」菜单收纳次级动作，
// 输入框独占剩余宽度；右侧麦克风与发送（生成中同位切换为停止）；清空/自动朗读在 + 菜单内。
// 参考主流 AI Sender：+ 菜单 + 右侧工具/发送，发送↔停止同位切换。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const R = path.join(__dirname, "../../src/renderer");
const html = fs.readFileSync(path.join(R, "assistant.html"), "utf8");
const chat = fs.readFileSync(path.join(R, "chat.js"), "utf8");
const form = (html.match(/<form id="chat-form"[\s\S]*?<\/form>/) || [""])[0];

describe("聊天 Sender：+ 菜单收纳次级动作，主行只留图标与输入框", () => {
  it("主行控件：+ 菜单、输入框、麦克风、停止/发送（图标）；次级动作在隐藏的 + 菜单里", () => {
    assert.match(form, /<div class="chat-menu-wrap">/);
    assert.match(form, /id="chat-more"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"[^>]*aria-controls="chat-menu"/);
    assert.match(form, /<div id="chat-menu" class="chat-menu" role="menu" aria-label="聊天更多功能" hidden>/);
    assert.match(form, /<input id="chat-input"/);
    // 主行（+ 菜单之外）不应再有自动朗读/清空文字按钮。
    const outsideMenu = form.replace(/<div class="chat-menu-wrap">[\s\S]*?<\/div>\s*<\/div>/, "");
    assert.doesNotMatch(outsideMenu, /chat-auto-read|chat-clear/);
    // 菜单内：自动朗读是 menuitemcheckbox（状态「关」），清空是 menuitem。
    const menu = (form.match(/<div id="chat-menu"[\s\S]*?<\/div>/) || [""])[0];
    assert.match(menu, /id="chat-auto-read"[^>]*role="menuitemcheckbox"[^>]*aria-checked="false"[^>]*aria-pressed="false"/);
    assert.match(menu, /<span class="chat-menu-label">自动朗读<\/span><span class="chat-menu-state">关<\/span>/);
    assert.match(menu, /id="chat-clear"[^>]*role="menuitem"[^>]*aria-label="清空对话"/);
    assert.match(menu, /<span class="chat-menu-label">清空对话<\/span>/);
    for (const id of ["chat-more", "chat-mic", "chat-stop", "chat-send"]) {
      const m = form.match(new RegExp(`<button[^>]*id="${id}"[^>]*>([\\s\\S]*?)</button>`));
      assert.ok(m, `${id} 缺失`);
      assert.match(m[1], /<svg[\s\S]*<\/svg>/, `${id} 应为图标按钮`);
    }
    assert.match(form, /id="chat-stop"[^>]*hidden/);
    assert.match(form, /id="chat-send"[^>]*disabled/);
    assert.match(html, /\.chat-form #chat-send:disabled \{ opacity: \.42; \}/);
  });

  it("可访问名/提示和紧凑尺寸；+ 菜单与菜单项有独立样式", () => {
    assert.match(form, /id="chat-more"[^>]*aria-label="更多功能"/);
    assert.match(form, /id="chat-mic"[^>]*aria-label="语音输入"/);
    assert.match(form, /id="chat-stop"[^>]*aria-label="停止这一轮"/);
    assert.match(form, /id="chat-send"[^>]*aria-label="发送"/);
    assert.match(html, /\.chat-form \.chat-ico \{[^}]*width: 34px; height: 34px;[^}]*display: grid; place-items: center/);
    assert.match(html, /\.chat-form \[hidden\] \{ display: none !important; \}/);
    assert.match(html, /\.chat-menu \{[^}]*position: absolute;[^}]*bottom: calc\(100% \+ 8px\)/);
    assert.match(html, /\.chat-menu-item \{[^}]*display: flex; align-items: center;/);
    assert.match(html, /\.chat-menu-item\.primary \{[^}]*rgba\(var\(--danger-rgb\),\.16\)/);
  });

  it("交互约定：发送↔停止同位；+ 菜单可开合/外点/ Esc；清空两步只换菜单标签与颜色", () => {
    assert.match(chat, /function setMenu\(open\)/);
    assert.match(chat, /moreBtn\.addEventListener\('click'/);
    assert.match(chat, /e\.key === 'Escape' && menu && !menu\.hidden/);
    assert.match(chat, /menu\.hidden = !open;/);
    // 生成中隐藏发送、显示停止（同一位置），静止时相反。
    assert.match(chat, /const showStop = awaiting\.size > 0 && !\(S\.chatStatus && S\.chatStatus\.agent\);/);
    assert.match(chat, /stopBtn\.hidden = !showStop;/);
    assert.match(chat, /if \(sendBtn\) \{[\s\S]*?sendBtn\.hidden = showStop;/);
    assert.match(chat, /sendBtn\.disabled = !\(inp && inp\.value\.trim\(\)\)/);
    assert.match(chat, /chatInput\.addEventListener\('input'/);
    // + 菜单项状态更新（非文字按钮替换）。
    assert.match(chat, /autoRead\.setAttribute\('aria-checked', String\(on\)\)/);
    assert.match(chat, /const state = autoRead\.querySelector\('\.chat-menu-state'\)/);
    assert.match(chat, /state\.textContent = on \? '开' : '关'/);
    assert.match(chat, /const label = b\.querySelector\('\.chat-menu-label'\)/);
    assert.match(chat, /label\.textContent = armed \? '确认清空' : '清空对话'/);
    assert.match(chat, /b\.classList\.toggle\('primary', armed\)/);
    assert.match(chat, /b\.setAttribute\('aria-label', armed \? '再点一次确认清空对话' : '清空对话'\)/);
    assert.doesNotMatch(chat, /chatClear\.textContent = '确认清空'/, "清空不应替换为文字");
  });
});
