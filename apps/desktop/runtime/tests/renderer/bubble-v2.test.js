"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const RUNTIME = path.join(__dirname, "../../src/renderer/runtime");
const modelUrl = pathToFileURL(path.join(RUNTIME, "bubble-model.js")).href;
const read = (name) => fs.readFileSync(path.join(RUNTIME, name), "utf8");

function mockClassList(initial = []) {
  const values = new Set(initial);
  return {
    add: (...names) => names.forEach((name) => values.add(name)),
    remove: (...names) => names.forEach((name) => values.delete(name)),
    contains: (name) => values.has(name),
    toggle(name, force) {
      const next = force === undefined ? !values.has(name) : !!force;
      if (next) values.add(name); else values.delete(name);
      return next;
    },
  };
}

function mockElement(rect = { left: 0, top: 0, right: 0, bottom: 0 }) {
  return {
    rect, classList: mockClassList(), style: {
      setProperty() {}, removeProperty() {},
    },
    dataset: {},
    getBoundingClientRect() { return { ...this.rect }; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    append() {},
    replaceChildren() {},
    addEventListener(type, fn) { (this.__ev || (this.__ev = {}))[type] = fn; },
    setAttribute() {},
    removeAttribute() {},
    contains() { return false },
  };
}

let bubbleRuntimePromise = null;
function loadBubbleRuntime() {
  if (!bubbleRuntimePromise) bubbleRuntimePromise = (async () => {
  const elements = Object.fromEntries([
    "petCanvas", "weatherCanvas", "petLayer", "bubble", "bubbleText", "bubbleActions",
    "bubbleMeasure", "hud", "busy-dot", "stage", "petWorld",
  ].map((id) => [id, mockElement()]));
  elements.petCanvas.focus = () => {};
  global.document = { getElementById: (id) => elements[id] || null, activeElement: null, createElement: () => mockElement() };
  global.getComputedStyle = () => ({ getPropertyValue: (name) => name === "--bubble-tail" ? "8px" : "" });
  global.location = { search: "", href: "file:///tmp/pet/index.html" };
  const viewport = { kind: "windowed", lastAck: { ok: true } };
  global.PetKernel = { Kernel: class {
    constructor() { this.capabilities = { get: (name) => name === "viewport" ? viewport : null }; }
  } };
  global.window = {
    devicePixelRatio: 1,
    createWeatherFX: () => ({}),
    matchMedia: () => ({ matches: false }),
    innerWidth: 128, innerHeight: 400,
    petAPI: {},
  };
  const bubble = await import(pathToFileURL(path.join(RUNTIME, "bubble.js")).href);
  const { state } = await import(pathToFileURL(path.join(RUNTIME, "state.js")).href);
  return { bubble, state, elements, viewport };
  })();
  return bubbleRuntimePromise;
}

describe("气泡 v2：grapheme 与阅读期限", () => {
  it("打字机不会拆开家庭 emoji、组合字符或旗帜", async () => {
    const { segmentGraphemes } = await import(modelUrl);
    assert.deepEqual(segmentGraphemes("A🐑B"), ["A", "🐑", "B"]);
    assert.deepEqual(segmentGraphemes("👨‍👩‍👧‍👦"), ["👨‍👩‍👧‍👦"]);
    assert.deepEqual(segmentGraphemes("e\u0301🇨🇳"), ["e\u0301", "🇨🇳"]);
  });

  it("交互内容至少 8 秒，打字耗时额外加入", async () => {
    const { bubbleHoldMs } = await import(modelUrl);
    assert.equal(bubbleHoldMs({ holdMs: 2600, interactive: false, typingMs: 100 }), 2700);
    assert.equal(bubbleHoldMs({ holdMs: 2600, interactive: true, typingMs: 100 }), 8100);
    assert.equal(bubbleHoldMs({ holdMs: 9000, interactive: true, typingMs: 100 }), 9100);
    assert.equal(bubbleHoldMs({ holdMs: 0, interactive: false, typingMs: 0 }), 0);
  });
  it("band 限高时正文预算扣除尾巴间距与尾巴半径", async () => {
    const { bubbleBodyLimit } = await import(modelUrl);
    assert.equal(bubbleBodyLimit(300, 8, 8), 288);
    assert.equal(bubbleBodyLimit(24, 8, 8), 12);
    assert.equal(bubbleBodyLimit(0, 8, 8), 0);
    // 只有 band 限高走这个预算；正常情况 granted >= requested 时 min(boxHeight, limit) 不改变高度。
    assert.equal(bubbleBodyLimit(50, 8, 8), 38);
  });
});

describe("气泡 v2：动作白名单", () => {
  it("只保留可序列化动作载荷，label 按 grapheme 限制且 id 去重", async () => {
    const { normalizeBubbleActions } = await import(modelUrl);
    const actions = normalizeBubbleActions([
      { id: "chat.continue", label: "继续", style: "primary", handler: "not-serialized" },
      { id: "chat.continue", label: "重复" },
      { id: "panel.open", label: "全文", style: "unexpected" },
      { id: "unknown", label: "拒绝" },
      { id: "bubble.dismiss", label: "👨‍👩‍👧‍👦" },
    ]);
    assert.deepEqual(actions, [
      { id: "chat.continue", label: "继续", style: "primary" },
      { id: "panel.open", label: "全文", style: "ghost" },
      { id: "bubble.dismiss", label: "👨‍👩‍👧‍👦", style: "ghost" },
    ]);
    assert.equal(actions[0].handler, undefined);
    assert.equal(normalizeBubbleActions([{ id: "panel.open", label: "一二三四五六七" }]).length, 0);
    assert.deepEqual(normalizeBubbleActions([{ id: "calm.breathe", label: "呼吸" }]),
      [{ id: "calm.breathe", label: "呼吸", style: "ghost" }], "新增动作不改 renderer 清单");
    assert.equal(normalizeBubbleActions([{ id: "unknown", label: "拒绝" }]).length, 0);
  });

  it("renderer 不写 innerHTML，也不接收 handler 或目标页面", async () => {
    const source = read("bubble.js");
    assert.doesNotMatch(source, /\.innerHTML\s*=/);
    assert.match(source, /normalizeBubbleActions\(opts\.actions\)/);
    assert.match(source, /invokeBubbleAction\(\{ bubbleId: id, generation, actionId \}\)/);
  });
});

describe("气泡 v2：流式滚动与时钟", () => {
  it("底部有 1px 容差，上翻后保持原 scrollTop，回底才跟随", async () => {
    const { isBubbleAtBottom, nextStreamScrollTop } = await import(modelUrl);
    assert.equal(isBubbleAtBottom({ scrollTop: 99, clientHeight: 100, scrollHeight: 200 }), true);
    assert.equal(isBubbleAtBottom({ scrollTop: 98, clientHeight: 100, scrollHeight: 200 }), false);
    assert.equal(nextStreamScrollTop({ following: false, previousScrollTop: 40, scrollHeight: 500, clientHeight: 100 }), 40);
    assert.equal(nextStreamScrollTop({ following: true, previousScrollTop: 40, scrollHeight: 500, clientHeight: 100 }), 400);
  });

  it("只在 IPC 边界把 performance deadline 换算成 epoch，暂停始终为 null", async () => {
    const { bubbleEpochExpiry } = await import(modelUrl);
    assert.equal(bubbleEpochExpiry(1100, 1000, 10000), 10100);
    assert.equal(bubbleEpochExpiry(null, 1000, 10000), null);
    assert.equal(bubbleEpochExpiry(Infinity, 1000, 10000), null);
  });
});

describe("气泡 v2：DOM 与统一关闭结构", () => {
  it("正文、动作和隐藏测量副本分离，旧 compact 单行方案已移除", () => {
    const html = fs.readFileSync(path.join(RUNTIME, "../index.html"), "utf8");
    assert.match(html, /id="bubbleText" class="bubble-text"/);
    assert.match(html, /id="bubbleActions" class="bubble-actions"/);
    assert.match(html, /id="bubbleMeasure" aria-hidden="true"/);
    assert.doesNotMatch(html, /#bubble\.compact/);
    assert.match(html, /\.bubble-text\s*\{[^}]*white-space:\s*normal/s);
    assert.match(html, /\.bubble-text\s*\{[^}]*text-overflow:\s*clip/s);
  });

  it("过期、抢占、开环、离场和宠物按下都汇入 dismissBubble", () => {
    const bubble = read("bubble.js");
    const pointer = read("pointer.js");
    const ui = read("ui.js");
    assert.match(bubble, /dismissBubble\(\{ reason: "expired"/);
    assert.match(bubble, /dismissBubble\(\{ reason: "replace", preserveBand: true \}\)/);
    assert.match(pointer, /dismissBubble\(\{ reason: kind \}\)/);
    assert.match(ui, /dismissBubble\(\{ reason: "pet-down" \}\)/);
    assert.doesNotMatch(pointer, /bubbleEl\.classList\.remove\("show"\)/);
    assert.match(bubble, /expectedGeneration/);
  });

  it("流式同 key 更新原会话，不重播打字机；debug 正文不混入按钮文字", () => {
    const bubble = read("bubble.js");
    const assistant = read("assistant.js");
    assert.match(bubble, /state\.BUBBLE\.key === key/);
    assert.match(bubble, /return updateBubbleContent\(text, opts\)/);
    assert.match(bubble, /bubbleKey: streamId \? `assistant-stream:\$\{streamId\}` : undefined/);
    assert.match(bubble, /bubbleText: visible \? state\.bubbleTextEl\.textContent/);
    assert.match(assistant, /speak\(s\.text, bubbleStreamOptions\(s\)\)/);
    assert.match(assistant, /\.\.\.bubbleDebug\(\)/);
  });
});


describe("气泡 v2：band 世界层与命中", () => {
  it("band 只扩展上方窗口，petWorld 始终按 P.w/P.h 贴底；inline 不读总窗高", async () => {
    const { bubble, state, elements } = await loadBubbleRuntime();
    state.P.w = 128;
    state.P.h = 128;
    state.BUBBLE.mode = "band";
    state.BUBBLE.band = 80;
    bubble.applyBubbleLayout({ boxHeight: 200 });
    // 80 是窗口增量，气泡正文只能用 80 - tailGap(tail+2=10) - tail/2(4) = 66；否则顶边会被窗口裁掉。
    assert.equal(elements.bubble.style.height, "66px");
    assert.equal(elements.petWorld.style.inset, "auto");
    assert.equal(elements.petWorld.style.top, "80px", "top=band：不等 innerHeight 更新也在原位");
    assert.equal(elements.petWorld.style.bottom, "auto");
    assert.equal(elements.petWorld.style.width, "128px");
    assert.equal(elements.petWorld.style.height, "128px");

    state.BUBBLE.mode = "inline";
    state.BUBBLE.band = 0;
    bubble.applyBubbleLayout({ boxHeight: 200 });
    assert.equal(elements.bubble.style.height, `${128 * 0.96}px`);
    assert.equal(elements.petWorld.style.inset, "0");
    assert.equal(elements.petWorld.style.bottom, "");
    assert.equal(elements.petWorld.style.top, "");
  });

  it("只有动作按钮和可滚动正文交互；band 空白可阻断宠物按压", async () => {
    const { bubble, state, elements } = await loadBubbleRuntime();
    state.BUBBLE.id = "b:1";
    state.BUBBLE.mode = "band";
    state.BUBBLE.scrollable = true;
    elements.bubble.classList.add("show");
    elements.bubble.rect = { left: 10, top: 10, right: 118, bottom: 100 };
    elements.bubbleText.rect = { left: 14, top: 40, right: 114, bottom: 96 };
    elements.petWorld.rect = { left: 0, top: 120, right: 128, bottom: 248 };
    const button = mockElement({ left: 60, top: 100, right: 100, bottom: 116 });
    elements.bubbleActions.querySelectorAll = () => [button];

    assert.equal(bubble.hitBubbleInteractive(80, 108), true);
    assert.equal(bubble.hitBubbleInteractive(20, 50), true);
    assert.equal(bubble.hitBubbleInteractive(20, 110), false);
    assert.equal(bubble.hitBubbleRegion(20, 110), true, "按钮间隙与空白不能落到宠物");
    assert.equal(bubble.hitBubbleRegion(20, 130), false);
    state.BUBBLE.scrollable = false;
    assert.equal(bubble.hitBubbleInteractive(20, 50), false);
    assert.equal(bubble.hitBubbleRegion(20, 50), true, "非滚动正文仍属于可见气泡");
  });

  it("宿主强制收回恢复世界层与指针缓存，且不重发 height:0", async () => {
    const { bubble, state, elements, viewport } = await loadBubbleRuntime();
    const calls = [];
    window.petAPI = { setBubbleBand: (request) => calls.push(request) };
    state.BUBBLE.id = "b:host";
    state.BUBBLE.mode = "band";
    state.BUBBLE.band = 80;
    elements.bubble.classList.add("show", "band");
    elements.petWorld.style.top = "80px";
    state.lastHit = true;

    assert.equal(bubble.dismissBubble({ reason: "host-reset", fromHost: true }), true);
    assert.deepEqual(calls, []);
    assert.equal(elements.petWorld.style.inset, "0");
    assert.equal(elements.petWorld.style.bottom, "");
    assert.equal(elements.petWorld.style.top, "");
    assert.equal(state.lastHit, null);
    assert.equal(viewport.lastAck, null);
    assert.equal(state.BUBBLE.id, null);
    assert.equal(state.BUBBLE.layoutGeometry, null);
  });
});


describe("气泡 v2：稳定 petRect 读者", () => {
  it("boot 与 sync 优先使用 pet，不用 band 总窗高初始化宠物", () => {
    const index = read("index.js");
    const assistant = read("assistant.js");
    assert.match(index, /const \{ win, pet, work, base, displays \} = await window\.petAPI\.getMoveBounds\(\)/);
    assert.match(index, /const stable = pet \|\| \(wasBloomed \? base : win\) \|\| win/);
    assert.match(index, /state\.P\.w = stable\.width/);
    assert.match(assistant, /\(\{ win: w, pet, work \}\)/);
    assert.match(assistant, /const stable = pet \|\| w/);
    assert.match(assistant, /state\.P\.w = stable\.width; state\.P\.h = stable\.height/);
    assert.match(assistant, /vp\.size = \{ width: stable\.width, height: stable\.height \}/);
  });

  it("天气与星环尺寸不读 band 总高，滚轮和空白不会触发宠物动作", () => {
    const loop = read("loop.js");
    const ring = read("../capabilities/ring.js");
    const ui = read("ui.js");
    assert.match(loop, /overlay\.render\(now, dt, state\.P\.w \|\| window\.innerWidth, state\.P\.h \|\| window\.innerHeight\)/);
    assert.match(ring, /const base = r && \(r\.base \|\| r\.pet \|\| r\.win\)/);
    assert.match(ring, /dismissBubble\(\{ reason: "ring-open" \}\)/);
    assert.match(ui, /if \(hitBubbleRegion\(e\.clientX, e\.clientY\)\) return/);
    assert.match(ui, /state\.bubbleEl\.contains\(e\.target\)\) return/);
  });
});

describe("气泡 v2：preserveBand 替换与 inline 回退", () => {
  it("新气泡因 pressing 走 inline 时，显式收回上一气泡的 band（不让宿主残留 band 拉伸宠物）", async () => {
    const { bubble, state } = await loadBubbleRuntime();
    const calls = [];
    window.petAPI.setBubbleBand = (req) => { calls.push(req); return { ok: true, mode: "inline", granted: 0 }; };
    window.petAPI.reportBubbleState = () => {};
    state.config = { bubble: { enabled: true, showMs: 2600, typewriter: false, typeMs: 0 }, petName: "小羯", petAddress: "你" };
    state.pressing = true; // requestBand 会因 pressing 直接 return null
    state.BUBBLE.id = "prev-band";
    state.BUBBLE.mode = "band";
    state.BUBBLE.band = 36;
    state.BUBBLE.generation = 3;
    state.bubbleEl.classList.add("show");
    assert.equal(bubble.showBubble("测试", { instant: true }), true);
    assert.equal(calls[0].bubbleId, "prev-band");
    assert.equal(calls[0].generation, 3);
    assert.equal(calls[0].height, 0);
    assert.equal(state.BUBBLE.mode, "inline");
    state.pressing = false;
    bubble.dismissBubble({ reason: "test" });
    state.config = null;
  });
});
describe("气泡 v2：外观与测量回归", () => {
  it("测量副本覆盖 .95 开场缩放，正文高度按 1:1 量", () => {
    const html = fs.readFileSync(path.join(RUNTIME, "../index.html"), "utf8");
    const block = /\n\s*#bubbleMeasure\s*\{([^}]*)\}/s.exec(html);
    assert.ok(block, "找不到 #bubbleMeasure 规则");
    assert.match(block[1], /transform:\s*translateX\(-50%\)\s*;/);
    assert.doesNotMatch(block[1], /scale\(/);
    assert.match(html, /#bubble\.scrollable:not\(\.at-end\)\s+\.bubble-text/);
  });

  it("还有下文时不标 at-end（底部淡出）；滚到底才恢复清晰，关闭时清掉", async () => {
    const { bubble, state, elements } = await loadBubbleRuntime();
    window.petAPI.setBubbleBand = () => ({ ok: true, mode: "inline", granted: 0 });
    window.petAPI.reportBubbleState = () => {};
    state.config = { bubble: { enabled: true, showMs: 2600, typewriter: false, typeMs: 0 }, petName: "小羯", petAddress: "你" };
    elements.bubbleText.scrollHeight = 240; elements.bubbleText.clientHeight = 100; elements.bubbleText.scrollTop = 0;
    assert.equal(bubble.showBubble("很长的一段正文", { instant: true }), true);
    assert.equal(elements.bubble.classList.contains("scrollable"), true);
    assert.equal(elements.bubble.classList.contains("at-end"), false);
    elements.bubbleText.scrollTop = 140;
    elements.bubbleText.__ev.scroll();
    assert.equal(elements.bubble.classList.contains("at-end"), true);
    bubble.dismissBubble({ reason: "test" });
    assert.equal(elements.bubble.classList.contains("at-end"), false);
    elements.bubbleText.scrollHeight = 0; elements.bubbleText.clientHeight = 0;
    state.config = null;
  });
});
