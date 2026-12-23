"use strict";
// 面板宠物头像：纯函数（alpha bbox / 主色 / 等比适配）+ 取图缓存 + 卡片标记。
// 在 node:vm 里跑真实的 panel-portraits.js / panel-views.js（stub fetch/Image/canvas），
// 不启动 Electron；证明 file:// 面板侧的取图→裁剪→缓存→重绘链路可行。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const RENDERER = path.join(__dirname, "../../src/renderer");
const PORTRAITS_SRC = fs.readFileSync(path.join(RENDERER, "panel-portraits.js"), "utf8");
const VIEWS_SRC = fs.readFileSync(path.join(RENDERER, "panel-views.js"), "utf8");
const HTML = fs.readFileSync(path.join(RENDERER, "assistant.html"), "utf8");

const SIZE = 120;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await sleep(5);
  }
  return false;
}

// vm 里造出的对象/数组原型属于另一个 realm，断言前转成本 realm 的普通值。
const plain = (v) => JSON.parse(JSON.stringify(v));
const ESC = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));

function makePixels(width, height, entries) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, r, g, b, a] of entries) {
    const i = (y * width + x) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
  }
  return data;
}

// 4×4 单帧：可见像素在 (1,1) 红、(2,2) 蓝 → bbox {1,1,2,2}，主色 128,0,128。
const FRAME_W = 4, FRAME_H = 4;
const FRAME_PIXELS = makePixels(FRAME_W, FRAME_H, [
  [1, 1, 255, 0, 0, 255],
  [2, 2, 0, 0, 255, 255],
]);

function loadPure() {
  const window = {};
  vm.runInNewContext(PORTRAITS_SRC, { window, console, setTimeout, clearTimeout }, { filename: "panel-portraits.js" });
  return window.PanelPortraits;
}

// 组装一套面板环境：真实 panel-portraits.js + 真实 panel-views.js 共享同一个 vm context。
function createIntegration(options = {}) {
  const state = {
    fetchCalls: [],
    imageLoads: [],
    canvases: [],
    inFlight: 0,
    maxInFlight: 0,
    pixels: options.pixels || FRAME_PIXELS,
    fetchDelay: options.fetchDelay || 0,
    fail: new Set(options.fail || []),
    decodeFail: new Set(options.decodeFail || []),
    webpUnsupported: !!options.webpUnsupported,
    metaOverride: options.metaOverride || {},
    pixelFactory: options.pixelFactory || null,
    bitmapCreates: [],
    bitmapClosed: 0,
  };

  function metaFor(packId) {
    if (state.metaOverride[packId]) return state.metaOverride[packId];
    return {
      ok: true,
      packId,
      frame: { x: 0, y: 0, w: FRAME_W, h: FRAME_H },
      sheet: { file: "atlas.webp", width: 8, height: 4 },
    };
  }

  async function fakeFetch(url, opts) {
    state.fetchCalls.push({ url, opts });
    const m = /^petpack:\/\/icon\/([^/]+)\/meta\.json$/.exec(url);
    const atlas = /^petpack:\/\/icon\/([^/]+)\/atlas\.webp$/.exec(url);
    const id = m ? decodeURIComponent(m[1]) : null;
    state.inFlight++;
    if (state.inFlight > state.maxInFlight) state.maxInFlight = state.inFlight;
    try {
      if (state.fetchDelay) await sleep(state.fetchDelay);
      if (atlas) {
        const aid = decodeURIComponent(atlas[1]);
        if (state.fail.has(aid)) return { ok: false, status: 404, blob: async () => ({}) };
        return { ok: true, status: 200, blob: async () => ({ kind: "fake-blob" }) };
      }
      if (!m || state.fail.has(id)) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => metaFor(id) };
    } finally {
      state.inFlight--;
    }
  }

  function FakeImage() {
    this.crossOrigin = null;
    this.naturalWidth = 8;
    this.naturalHeight = 4;
    this.width = 8;
    this.height = 4;
    this.src = "";
    this.onload = null;
    this.onerror = null;
    const self = this;
    this.decode = () => {
      state.imageLoads.push({ src: self.src, crossOrigin: self.crossOrigin });
      const m = /^petpack:\/\/icon\/([^/]+)\/atlas\.webp$/.exec(self.src);
      const id = m ? decodeURIComponent(m[1]) : null;
      if (!m || state.decodeFail.has(id)) return Promise.reject(new Error("decode-failed"));
      return Promise.resolve();
    };
  }

  const fakeDocument = {
    createElement(tag) {
      if (tag !== "canvas") throw new Error(`unexpected tag ${tag}`);
      const canvas = {
        width: 0,
        height: 0,
        _draws: [],
        _toDataURLTypes: [],
        getContext() {
          return {
            imageSmoothingEnabled: false,
            imageSmoothingQuality: "",
            clearRect() {},
            drawImage(img, ...args) { canvas._draws.push({ img, args, width: canvas.width, height: canvas.height }); },
            getImageData(x, y, w, h) {
              if (state.pixelFactory) return { data: state.pixelFactory(w, h) };
              return { data: new Uint8ClampedArray(state.pixels), width: FRAME_W, height: FRAME_H };
            },
          };
        },
        toDataURL(type) {
          canvas._toDataURLTypes.push(type);
          if (type === "image/webp" && state.webpUnsupported) return "data:image/png;base64,PNG-STUB";
          if (type === "image/webp") return "data:image/webp;base64,WEBP-STUB";
          return "data:image/png;base64,PNG-STUB";
        },
      };
      state.canvases.push(canvas);
      return canvas;
    },
  };

  const window = {};
  const sandbox = {
    window,
    console,
    setTimeout,
    clearTimeout,
    Image: FakeImage,
    document: fakeDocument,
  };
  if (options.bitmap) {
    sandbox.createImageBitmap = async (blob, opts) => {
      state.bitmapCreates.push({ blob, opts: opts || {} });
      if (options.bitmapFail) throw new Error("bitmap-fail");
      return {
        width: options.bitmap.width,
        height: options.bitmap.height,
        close() { state.bitmapClosed++; },
      };
    };
  }
  if (!options.noFetch) sandbox.fetch = fakeFetch;
  const context = vm.createContext(sandbox);
  vm.runInContext(PORTRAITS_SRC, context, { filename: "panel-portraits.js" });
  return { context, window, state, api: window.PanelPortraits };
}

function createPanel(sandboxWindow, opts = {}) {
  let writes = 0;
  const inner = {
    _html: "",
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = v; writes++; },
  };
  let petVisible = opts.petVisible !== false;
  const viewPacks = { classList: { contains: (c) => c === "on" && petVisible } };
  const $ = (sel) => (sel === "#packs-inner" ? inner : sel === "#view-packs" ? viewPacks : null);
  // 与 assistant.js 的 S 形状一致：renderPacks 以 S.view/S.subs.pet 判断目标视图。
  const S = {
    view: petVisible ? "pet" : "todo",
    subs: { pet: "packs" },
    packInfo: opts.packInfo || { ok: true, packs: [] },
  };
  const views = sandboxWindow.createPanelViews({
    S,
    $,
    esc: ESC,
    viewBusy: () => false,
    setView: () => {},
    render: () => {},
  });
  return {
    views,
    S,
    inner,
    get writes() { return writes; },
    setPetVisible(v) {
      petVisible = v;
      S.view = v ? "pet" : "todo";
    },
  };
}

function cardHtml(html, attr) {
  const at = html.indexOf(attr);
  assert.ok(at >= 0, `html 里缺少 ${attr}`);
  const start = html.lastIndexOf("<button", at);
  const end = html.indexOf("</button>", at);
  assert.ok(start >= 0 && end > at, `${attr} 不在完整 button 内`);
  return html.slice(start, end + "</button>".length);
}

describe("panel-portraits 纯函数", () => {
  const api = loadPure();

  it("暴露 ensure/get 与纯函数", () => {
    for (const fn of ["ensure", "get", "alphaBounds", "tintFromPixels", "fitBox", "frameRectFor"]) {
      assert.equal(typeof api[fn], "function", `缺少 ${fn}`);
    }
    assert.equal(api.get("unknown"), null);
    assert.equal(api.get(null), null);
  });

  it("alphaBounds：按 alpha 阈值收紧包围盒，全透明返回 null", () => {
    const px = makePixels(4, 3, [
      [1, 1, 10, 20, 30, 16],
      [3, 2, 10, 20, 30, 255],
      [0, 0, 10, 20, 30, 15], // 低于默认阈值 16，不计入
    ]);
    assert.deepEqual(plain(api.alphaBounds(px, 4, 3)), { x: 1, y: 1, w: 3, h: 2 });
    assert.deepEqual(plain(api.alphaBounds(px, 4, 3, 200)), { x: 3, y: 2, w: 1, h: 1 });
    assert.equal(api.alphaBounds(px, 4, 3, 255).w, 1, "threshold=255 只留最不透明像素");
    assert.equal(api.alphaBounds(px, 4, 3, 256), null);
    assert.equal(api.alphaBounds(makePixels(2, 2, []), 2, 2), null);
    assert.equal(api.alphaBounds(null, 2, 2), null);
    assert.equal(api.alphaBounds(px, 0, 3), null);
    assert.equal(api.alphaBounds(px, 4, 3, 0).w, 3, "threshold=0 时仍忽略全透明像素");
  });

  it("tintFromPixels：不透明像素按 alpha 加权求均值", () => {
    const two = makePixels(2, 1, [[0, 0, 255, 0, 0, 255], [1, 0, 0, 0, 255, 255]]);
    assert.equal(api.tintFromPixels(two, 2, 1), "128,0,128");

    // 两个不透明像素按 alpha 加权：r=200*255/425=120，g=200*170/425=80。
    const weighted = makePixels(2, 1, [[0, 0, 200, 0, 0, 255], [1, 0, 0, 200, 0, 170]]);
    assert.equal(api.tintFromPixels(weighted, 2, 1), "120,80,0");

    // 有完全不透明像素时忽略 alpha < 128 的像素。
    const ignoreSoft = makePixels(2, 1, [[0, 0, 255, 0, 0, 255], [1, 0, 0, 255, 0, 64]]);
    assert.equal(api.tintFromPixels(ignoreSoft, 2, 1), "255,0,0");
  });

  it("tintFromPixels：没有不透明像素时退回可见像素；全透明/null 返回 null", () => {
    const soft = makePixels(1, 1, [[0, 0, 200, 100, 50, 64]]);
    assert.equal(api.tintFromPixels(soft, 1, 1), "200,100,50");
    assert.equal(api.tintFromPixels(makePixels(2, 2, []), 2, 2), null);
    assert.equal(api.tintFromPixels(null, 2, 2), null);

    // bounds 之外的像素不计入主色。
    const grid = makePixels(3, 1, [[0, 0, 255, 0, 0, 255], [2, 0, 0, 0, 255, 255]]);
    assert.equal(api.tintFromPixels(grid, 3, 1, { x: 0, y: 0, w: 1, h: 1 }), "255,0,0");
  });

  it("fitBox：等比塞进方形并保留留白", () => {
    const tall = api.fitBox({ x: 10, y: 20, w: 100, h: 200 }, 120, 0.1);
    assert.deepEqual(plain(tall), { sx: 10, sy: 20, sw: 100, sh: 200, dx: 36, dy: 12, dw: 48, dh: 96 });
    const wide = api.fitBox({ x: 0, y: 0, w: 200, h: 100 }, 120, 0.1);
    assert.deepEqual(plain(wide), { sx: 0, sy: 0, sw: 200, sh: 100, dx: 12, dy: 36, dw: 96, dh: 48 });

    // 任意 bbox 都落在留白框内、保持宽高比、水平垂直居中。
    for (const b of [{ w: 1, h: 1 }, { w: 50, h: 200 }, { w: 300, h: 20 }, { w: 7, h: 3 }]) {
      const box = api.fitBox({ x: 5, y: 5, ...b }, SIZE, 0.09);
      const pad = SIZE * 0.09;
      assert.ok(box.dx >= pad - 1e-9, "左留白不足");
      assert.ok(box.dy >= pad - 1e-9, "上留白不足");
      assert.ok(box.dx + box.dw <= SIZE - pad + 1e-9, "右留白不足");
      assert.ok(box.dy + box.dh <= SIZE - pad + 1e-9, "下留白不足");
      assert.ok(Math.abs(box.dx + box.dw / 2 - SIZE / 2) < 1e-9, "未水平居中");
      assert.ok(Math.abs(box.dy + box.dh / 2 - SIZE / 2) < 1e-9, "未垂直居中");
      assert.ok(Math.abs(box.dw / box.dh - b.w / b.h) < 1e-9, "宽高比失真");
    }

    // 默认留白 9%；padding 越界会被夹住；非法输入返回 null。
    const dflt = api.fitBox({ x: 0, y: 0, w: 100, h: 100 }, SIZE);
    assert.ok(Math.abs(dflt.dx - SIZE * 0.09) < 1e-9);
    assert.ok(api.fitBox({ x: 0, y: 0, w: 10, h: 10 }, SIZE, 9).dw > 0);
    assert.ok(api.fitBox({ x: 0, y: 0, w: 10, h: 10 }, SIZE, -3).dw > 0);
    assert.equal(api.fitBox(null, SIZE), null);
    assert.equal(api.fitBox({ x: 0, y: 0, w: 0, h: 10 }, SIZE), null);
    assert.equal(api.fitBox({ x: 0, y: 0, w: 10, h: 10 }, 0), null);
  });

  it("frameRectFor：元数据坐标按实际图像尺寸换算（整图 / 预缩放位图共用）", () => {
    const sheet = { width: 512, height: 512 };
    const frame = { x: 256, y: 0, w: 256, h: 256 };
    // 整图：1:1。
    assert.deepEqual(plain(api.frameRectFor(frame, sheet, 512, 512)), { x: 256, y: 0, w: 256, h: 256 });
    // 预缩放：整张 512→256，帧矩形同步减半。
    assert.deepEqual(plain(api.frameRectFor(frame, sheet, 256, 256)), { x: 128, y: 0, w: 128, h: 128 });
    // 非等比 / 取整后仍落在图内。
    assert.deepEqual(plain(api.frameRectFor({ x: 10, y: 20, w: 100, h: 50 }, { width: 400, height: 200 }, 200, 100)), { x: 5, y: 10, w: 50, h: 25 });
    assert.equal(api.frameRectFor({ x: 400, y: 0, w: 100, h: 10 }, { width: 400, height: 200 }, 400, 200), null, "越界拒绝");
    assert.equal(api.frameRectFor(null, sheet, 256, 256), null);
    assert.equal(api.frameRectFor(frame, sheet, 0, 256), null);
  });
});

describe("panel-portraits 取图与缓存", () => {
  it("取 meta → crossOrigin 取 atlas → 按 bbox 裁成方形 data URL，缓存到 get()", async () => {
    const env = createIntegration();
    let updates = 0;
    env.api.ensure([{ id: "pack-a" }], () => { updates++; });
    assert.equal(await waitFor(() => env.api.get("pack-a") !== null), true, "头像未就绪");
    assert.equal(await waitFor(() => updates > 0), true, "onUpdate 未触发");

    const art = env.api.get("pack-a");
    assert.deepEqual(plain(art), { src: "data:image/webp;base64,WEBP-STUB", tint: "128,0,128" });
    // get 返回副本，调用方改它不会污染缓存。
    art.tint = "0,0,0";
    assert.equal(env.api.get("pack-a").tint, "128,0,128");

    assert.equal(env.state.fetchCalls.length, 1);
    assert.equal(env.state.fetchCalls[0].url, "petpack://icon/pack-a/meta.json");
    assert.deepEqual(plain(env.state.fetchCalls[0].opts), { cache: "no-store" });
    assert.deepEqual(plain(env.state.imageLoads), [
      { src: "petpack://icon/pack-a/atlas.webp", crossOrigin: "anonymous" },
    ]);

    // 两张临时画布：先按帧尺寸读像素，再在 120×120 输出肖像。
    assert.equal(env.state.canvases.length, 2);
    const [srcCanvas, outCanvas] = env.state.canvases;
    // 画布在画完/读完后会显式清零释放后备存储，所以尺寸看绘制当时的快照。
    assert.equal(srcCanvas._draws[0].width, FRAME_W);
    assert.equal(srcCanvas._draws[0].height, FRAME_H);
    assert.equal(srcCanvas.width, 0, "临时画布应释放");
    assert.equal(srcCanvas.height, 0, "临时画布应释放");
    assert.equal(srcCanvas._draws.length, 1);
    assert.deepEqual(plain(srcCanvas._draws[0].args), [0, 0, 4, 4, 0, 0, 4, 4]);
    assert.equal(outCanvas._draws[0].width, SIZE);
    assert.equal(outCanvas._draws[0].height, SIZE);
    assert.equal(outCanvas.width, 0, "输出画布应释放");
    assert.equal(outCanvas.height, 0, "输出画布应释放");
    assert.deepEqual(outCanvas._toDataURLTypes, ["image/webp"]);
    const draw = outCanvas._draws[0].args;
    assert.deepEqual(draw.slice(0, 4), [1, 1, 2, 2], "应只画 alpha bbox 区域");
    const inner = SIZE * (1 - 0.09 * 2);
    for (const [i, expected] of [[4, (SIZE - inner) / 2], [5, (SIZE - inner) / 2], [6, inner], [7, inner]]) {
      assert.ok(Math.abs(draw[i] - expected) < 1e-6, `目标矩形参数 ${i} 应为 ${expected}，实际 ${draw[i]}`);
    }
    assert.ok(Math.abs(draw[4] + draw[6] / 2 - SIZE / 2) < 1e-6, "肖像未水平居中");
    assert.ok(Math.abs(draw[5] + draw[7] / 2 - SIZE / 2) < 1e-6, "肖像未垂直居中");
  });

  it("优先 createImageBitmap 预缩放：解码到 idle 帧 ≤128px，不建整图 Image，位图用完即关", async () => {
    const env = createIntegration({
      bitmap: { width: 256, height: 256 },
      metaOverride: {
        "big-pack": {
          ok: true, packId: "big-pack",
          frame: { x: 0, y: 0, w: 256, h: 256 },
          sheet: { file: "atlas.webp", width: 512, height: 512 },
        },
      },
      pixelFactory: (w, h) => makePixels(w, h, [[10, 10, 255, 0, 0, 255], [w - 11, h - 11, 0, 0, 255, 255]]),
    });
    env.api.ensure([{ id: "big-pack" }], null);
    assert.equal(await waitFor(() => env.api.get("big-pack") !== null), true, "头像未就绪");

    assert.equal(env.state.imageLoads.length, 0, "不应退回整图 Image 解码");
    assert.equal(env.state.bitmapCreates.length, 1);
    assert.deepEqual(plain(env.state.bitmapCreates[0].opts), {
      resizeQuality: "high", resizeWidth: 256, resizeHeight: 256,
    });
    assert.equal(env.state.bitmapClosed, 1, "位图用完应 close 释放");
    assert.deepEqual(
      env.state.fetchCalls.map((c) => c.url),
      ["petpack://icon/big-pack/meta.json", "petpack://icon/big-pack/atlas.webp"],
    );
    const [srcCanvas] = env.state.canvases;
    assert.equal(srcCanvas._draws[0].width, 128, "帧矩形应按预缩放比例减半");
    assert.equal(srcCanvas._draws[0].height, 128);
    assert.deepEqual(plain(srcCanvas._draws[0].args), [0, 0, 128, 128, 0, 0, 128, 128]);
    assert.equal(env.api.get("big-pack").tint, "128,0,128");
  });

  it("createImageBitmap 失败时回退整图 Image，不丢头像", async () => {
    const env = createIntegration({ bitmap: { width: 256, height: 256 }, bitmapFail: true });
    env.api.ensure([{ id: "pack-a" }], null);
    assert.equal(await waitFor(() => env.api.get("pack-a") !== null), true);
    assert.equal(env.state.bitmapCreates.length, 1);
    assert.equal(env.state.imageLoads.length, 1, "应回退到 Image 路径");
    assert.equal(env.api.get("pack-a").tint, "128,0,128");
  });

  it("浏览器不支持 webp 编码时退回 png", async () => {
    const env = createIntegration({ webpUnsupported: true });
    env.api.ensure([{ id: "pack-a" }], null);
    assert.equal(await waitFor(() => env.api.get("pack-a") !== null), true);
    const art = env.api.get("pack-a");
    assert.equal(art.src, "data:image/png;base64,PNG-STUB");
    assert.deepEqual(env.state.canvases[1]._toDataURLTypes, ["image/webp", "image/png"]);
  });

  it("onUpdate 按 80ms 合并：一批头像就绪只回调一次", async () => {
    const env = createIntegration();
    let updates = 0;
    env.api.ensure([{ id: "pack-a" }, { id: "pack-b" }, { id: "pack-c" }], () => { updates++; });
    assert.equal(await waitFor(() => updates > 0), true);
    await sleep(140);
    assert.equal(updates, 1, "80ms 窗口内多张头像就绪应合并为一次 onUpdate");
    assert.ok(env.api.get("pack-a") && env.api.get("pack-b") && env.api.get("pack-c"));
  });

  it("并发上限 3：5 个包分批取图，全部成功", async () => {
    const env = createIntegration({ fetchDelay: 12 });
    const packs = ["p1", "p2", "p3", "p4", "p5"].map((id) => ({ id }));
    let updates = 0;
    env.api.ensure(packs, () => { updates++; });
    assert.equal(await waitFor(() => packs.every((p) => env.api.get(p.id) !== null)), true, "头像未全部就绪");
    assert.equal(env.state.maxInFlight, 3, "并发应恰好压在上限 3");
    assert.equal(env.state.fetchCalls.length, 5);
    assert.equal(await waitFor(() => updates > 0), true);
    await sleep(140);
    assert.equal(updates, 1);
  });

  it("失败缓存：404 / 坏 meta / 图片解码失败都静默回退且不重试", async () => {
    const env = createIntegration({
      fail: ["bad-404"],
      decodeFail: ["bad-img"],
      metaOverride: {
        "bad-meta": { ok: true, packId: "other", frame: { x: 0, y: 0, w: 4, h: 4 }, sheet: { file: "atlas.webp", width: 8, height: 4 } },
      },
    });
    const packs = ["bad-404", "bad-meta", "bad-img"].map((id) => ({ id }));
    let updates = 0;
    env.api.ensure(packs, () => { updates++; });
    assert.equal(await waitFor(() => env.state.fetchCalls.length >= 3), true);
    await sleep(40);
    for (const id of packs.map((p) => p.id)) assert.equal(env.api.get(id), null);
    assert.equal(updates, 0, "全失败时不应触发重绘");

    const before = env.state.fetchCalls.length;
    env.api.ensure(packs, () => { updates++; });
    await sleep(40);
    assert.equal(env.state.fetchCalls.length, before, "失败结果应被缓存，不再重复请求");
    assert.equal(env.state.imageLoads.filter((l) => l.src.includes("bad-404")).length, 0);
    assert.equal(env.state.imageLoads.filter((l) => l.src.includes("bad-meta")).length, 0);
  });

  it("没有 fetch 或输入非法时 ensure/get 不抛异常", async () => {
    const env = createIntegration({ noFetch: true });
    env.api.ensure([{ id: "pack-a" }], () => {});
    await sleep(30);
    assert.equal(env.api.get("pack-a"), null);

    const env2 = createIntegration();
    for (const bad of [null, undefined, "not-an-array", 42, [null, {}, { id: 7 }, { id: "" }]]) {
      env2.api.ensure(bad, () => {});
    }
    env2.api.ensure([{ id: "pack-a" }, "pack-b"], null);
    assert.equal(await waitFor(() => env2.api.get("pack-a") !== null && env2.api.get("pack-b") !== null), true);
    assert.equal(env2.state.fetchCalls.length, 2, "非法条目应被忽略");
  });

  it("pack id 会经过 encodeURIComponent 再拼 petpack://icon", async () => {
    const env = createIntegration();
    env.api.ensure([{ id: "a b/c" }], null);
    assert.equal(await waitFor(() => env.state.fetchCalls.length > 0), true);
    assert.equal(env.state.fetchCalls[0].url, "petpack://icon/a%20b%2Fc/meta.json");
  });
});

describe("renderPacks 卡片标记与真实头像接入", () => {
  const PACKS = [
    { id: "beta", name: "Beta", version: "0.1.0", builtin: false, active: false },
    { id: "capricorn", name: "小羯", version: "1.0.0", builtin: true, active: true },
    { id: "gamma", name: "Gamma", version: "2.3.4", builtin: false, active: false },
  ];

  it("首屏：无头像时用首字色块；当前包置顶高亮；卡片结构/属性齐全", () => {
    const env = createIntegration();
    vm.runInContext(VIEWS_SRC, env.context, { filename: "panel-views.js" });
    const panel = createPanel(env.window, { packInfo: { ok: true, packs: PACKS } });
    panel.views.renderPacks();
    const html = panel.inner.innerHTML;

    // 当前宠物置顶，导入卡垫底。
    assert.ok(html.indexOf('data-id="capricorn"') < html.indexOf('data-id="beta"'));
    assert.ok(html.indexOf('data-id="beta"') < html.indexOf('data-cmd="pack-import"'));
    assert.match(html, /<div class="section pack-head">宠物包\s*<span class="pack-count">3 个 · 当前 小羯<\/span><\/div>/);
    assert.match(html, /<div class="pack-grid">/);

    const activeCard = cardHtml(html, 'data-id="capricorn"');
    assert.match(activeCard, /^<button type="button" class="pack-card is-active" data-cmd="pack-switch" data-id="capricorn"\s+aria-pressed="true" aria-label="小羯（使用中）" title="小羯">/);
    assert.match(activeCard, /<span class="pack-ava" data-tone="\d" aria-hidden="true">小<\/span>/);
    assert.match(activeCard, /<span class="pack-info">\s*<span class="pack-title"><span class="pack-name">小羯<\/span><span class="pack-on">使用中<\/span><\/span>\s*<span class="pack-meta">内置 · v1\.0\.0<\/span>\s*<\/span>/);
    assert.doesNotMatch(activeCard, /has-art|<img|pack-top|pack-foot/);

    const betaCard = cardHtml(html, 'data-id="beta"');
    assert.match(betaCard, /^<button type="button" class="pack-card " data-cmd="pack-switch" data-id="beta"\s+aria-pressed="false" aria-label="Beta，点击切换" title="Beta">/);
    assert.match(betaCard, /<span class="pack-ava" data-tone="\d" aria-hidden="true">BE<\/span>/);
    assert.match(betaCard, /<span class="pack-title"><span class="pack-name">Beta<\/span><\/span>/);
    assert.match(betaCard, /<span class="pack-meta">已安装 · v0\.1\.0<\/span>/);
    assert.doesNotMatch(betaCard, /pack-on/);

    const addCard = cardHtml(html, 'data-cmd="pack-import"');
    assert.match(addCard, /^<button type="button" class="pack-card pack-add" data-cmd="pack-import" aria-label="导入宠物包或外部宠物">/);
    assert.match(addCard, /<span class="pack-ava add" aria-hidden="true">＋<\/span>/);
    assert.match(addCard, /<span class="pack-info">\s*<span class="pack-title"><span class="pack-name">导入宠物包<\/span><\/span>\s*<span class="pack-meta">宠物包 \/ 外部宠物<\/span>\s*<\/span>/);
    assert.doesNotMatch(addCard, /data-id=|title=/);

    // packsSig 缓存：同样的状态不重复写 DOM。
    panel.views.renderPacks();
    assert.equal(panel.writes, 1);
  });

  it("头像异步就绪后只重绘可见的宠物页，旧的字母头像被真实肖像替换", async () => {
    const env = createIntegration();
    vm.runInContext(VIEWS_SRC, env.context, { filename: "panel-views.js" });
    const panel = createPanel(env.window, { packInfo: { ok: true, packs: PACKS }, petVisible: true });
    panel.views.renderPacks();
    assert.match(panel.inner.innerHTML, /aria-hidden="true">小<\/span>/);
    assert.equal(await waitFor(() => panel.writes >= 2), true, "头像就绪后没有触发重绘");
    await sleep(140);
    assert.equal(panel.writes, 2, "一批头像只应触发一次 debounce 重绘");

    const html = panel.inner.innerHTML;
    const activeCard = cardHtml(html, 'data-id="capricorn"');
    assert.match(activeCard, /<span class="pack-ava has-art" data-tone="\d" style="--tint:128,0,128" aria-hidden="true"><img src="data:image\/webp;base64,WEBP-STUB" alt="" draggable="false"><\/span>/);
    assert.match(activeCard, /<span class="pack-title"><span class="pack-name">小羯<\/span><span class="pack-on">使用中<\/span><\/span>/);
    const betaCard = cardHtml(html, 'data-id="beta"');
    assert.match(betaCard, /class="pack-ava has-art"[^>]*><img src="data:image\/webp;base64,WEBP-STUB"/);
    assert.doesNotMatch(betaCard, />BE</, "已拿到肖像的卡片不应再显示首字");

    // 再渲染一次不再写 DOM；所有包只取过一次。
    panel.views.renderPacks();
    assert.equal(panel.writes, 2);
    for (const p of PACKS) {
      const metaFetches = env.state.fetchCalls.filter((c) => c.url === `petpack://icon/${p.id}/meta.json`);
      assert.equal(metaFetches.length, 1, `${p.id} 应只取一次 meta`);
    }
  });

  it("懒加载：不在宠物页时不取图；切到宠物页才开始取图并铺上肖像", async () => {
    const env = createIntegration();
    vm.runInContext(VIEWS_SRC, env.context, { filename: "panel-views.js" });
    const panel = createPanel(env.window, { packInfo: { ok: true, packs: PACKS }, petVisible: false });
    panel.views.renderPacks();
    assert.match(panel.inner.innerHTML, /aria-hidden="true">小<\/span>/);
    await sleep(140);
    assert.equal(env.state.fetchCalls.length, 0, "不在宠物页时不应发 petpack://icon 请求");
    assert.equal(env.state.canvases.length, 0, "不在宠物页时不应解码/绘制头像");
    assert.equal(panel.writes, 1);

    // 切到宠物页：首帧仍先显示首字（不阻塞渲染），随后异步替换为肖像。
    panel.setPetVisible(true);
    panel.views.renderPacks();
    assert.equal(panel.writes, 1, "切页首帧 markup 未变，不应重写");
    assert.equal(env.state.fetchCalls.length, PACKS.length);
    assert.equal(await waitFor(() => panel.writes >= 2), true, "切到宠物页后没有重绘出头像");
    await sleep(140);
    assert.equal(panel.writes, 2);
    assert.match(
      cardHtml(panel.inner.innerHTML, 'data-id="capricorn"'),
      /class="pack-ava has-art"[^>]*style="--tint:128,0,128"/,
    );
  });

  it("切页瞬间 renderPacks 先于 .view.on 执行：仍按目标视图立即取图，就绪后再重绘", async () => {
    const env = createIntegration();
    vm.runInContext(VIEWS_SRC, env.context, { filename: "panel-views.js" });
    const panel = createPanel(env.window, { packInfo: { ok: true, packs: PACKS }, petVisible: false });
    // 模拟 assistant.js render()：S.view 已切到 pet，但 #view-packs 尚未加上 .on。
    panel.S.view = "pet";
    panel.views.renderPacks();
    assert.equal(env.state.fetchCalls.length, PACKS.length, "首次切到宠物页应立刻开始取图，不等下一次刷新");
    // 随后 render() 切上 .view.on；头像就绪后回调看到可见并重绘。
    panel.setPetVisible(true);
    assert.equal(await waitFor(() => panel.writes >= 2), true);
    assert.match(cardHtml(panel.inner.innerHTML, 'data-id="capricorn"'), /class="pack-ava has-art"/);
  });

  it("取图途中切走：头像在后台继续建好但不重绘当前页；切回直接用缓存铺图", async () => {
    const env = createIntegration();
    vm.runInContext(VIEWS_SRC, env.context, { filename: "panel-views.js" });
    const panel = createPanel(env.window, { packInfo: { ok: true, packs: PACKS }, petVisible: true });
    panel.views.renderPacks();
    assert.equal(env.state.fetchCalls.length, PACKS.length, "在宠物页应立即开始取图");
    // 头像还在解码/debounce 窗口内就切到别的页。
    panel.setPetVisible(false);
    assert.equal(await waitFor(() => PACKS.every((p) => env.api.get(p.id) !== null)), true);
    await sleep(140);
    assert.equal(panel.writes, 1, "宠物页不可见时头像就绪不应重绘");

    // 切回宠物页：直接用缓存铺图，不再发请求。
    panel.setPetVisible(true);
    panel.views.renderPacks();
    assert.equal(panel.writes, 2);
    assert.equal(env.state.fetchCalls.length, PACKS.length, "切回宠物页不应重新取图");
    assert.match(cardHtml(panel.inner.innerHTML, 'data-id="beta"'), /class="pack-ava has-art"/);
  });

  it("隐藏期间新增的包不提前取图；切回宠物页才开始取并铺图", async () => {
    const env = createIntegration();
    vm.runInContext(VIEWS_SRC, env.context, { filename: "panel-views.js" });
    const all = [...PACKS, { id: "delta", name: "Delta", version: "0.2.0", builtin: false, active: false }];
    const panel = createPanel(env.window, { packInfo: { ok: true, packs: PACKS }, petVisible: true });
    panel.views.renderPacks();
    assert.equal(await waitFor(() => panel.writes >= 2), true);

    panel.setPetVisible(false);
    panel.S.packInfo = { ok: true, packs: all };
    panel.views.renderPacks(); // 模拟后台 2s 刷新
    const hiddenWrites = panel.writes;
    await sleep(140);
    assert.equal(
      env.state.fetchCalls.filter((c) => c.url === "petpack://icon/delta/meta.json").length,
      0,
      "隐藏时新增的包不应提前取图",
    );
    assert.equal(panel.writes, hiddenWrites, "宠物页不可见时不应重绘");

    panel.setPetVisible(true);
    panel.views.renderPacks();
    assert.equal(env.state.fetchCalls.filter((c) => c.url === "petpack://icon/delta/meta.json").length, 1);
    assert.equal(await waitFor(() => panel.writes > hiddenWrites), true);
    assert.match(
      cardHtml(panel.inner.innerHTML, 'data-id="delta"'),
      /class="pack-ava has-art"[^>]*><img src="data:image\/webp;base64,WEBP-STUB"/,
    );
  });

  it("包名/版本/头像地址都经过 HTML 转义", () => {
    const env = createIntegration({ noFetch: true });
    vm.runInContext(VIEWS_SRC, env.context, { filename: "panel-views.js" });
    const panel = createPanel(env.window, {
      packInfo: { ok: true, packs: [{ id: "evil", name: 'A"&<b>', version: "1<2", builtin: false, active: true }] },
    });
    panel.views.renderPacks();
    const html = panel.inner.innerHTML;
    assert.match(html, /title="A&quot;&amp;&lt;b&gt;"/);
    assert.match(html, /aria-label="A&quot;&amp;&lt;b&gt;（使用中）"/);
    assert.match(html, /已安装 · v1&lt;2/);
    assert.match(html, /<span class="pack-ava" data-tone="\d" aria-hidden="true">A<\/span>/);
    assert.doesNotMatch(html, /<b>/);
  });
});

describe("静态约束（接线与命名）", () => {
  const viewsSrc = VIEWS_SRC;
  const portraitsSrc = PORTRAITS_SRC;

  it("assistant.html 在 panel-views.js 之前加载 panel-portraits.js", () => {
    const portraitsAt = HTML.indexOf('<script src="./panel-portraits.js"></script>');
    const viewsAt = HTML.indexOf('<script src="./panel-views.js"></script>');
    assert.ok(portraitsAt > 0, "assistant.html 缺少 panel-portraits.js 脚本");
    assert.ok(viewsAt > portraitsAt, "panel-portraits.js 必须在 panel-views.js 之前加载");
  });

  it("panel-views.js 走 window.PanelPortraits 的 get/ensure；取图 URL 只在 panel-portraits.js 里", () => {
    assert.match(viewsSrc, /window\.PanelPortraits\.get\(/);
    assert.match(viewsSrc, /window\.PanelPortraits\.ensure\(/);
    assert.match(viewsSrc, /#view-packs/);
    // 懒加载：按 S 的目标视图（宠物 › 宠物包）门控，DOM 的 .on 仅作兜底。
    assert.match(viewsSrc, /S\.view === 'pet'/);
    assert.match(viewsSrc, /S\.subs\.pet === 'packs'/);
    assert.match(viewsSrc, /viewVisible && window\.PanelPortraits/);
    assert.doesNotMatch(viewsSrc, /petpack:\/\/icon/, "取图协议地址只应出现在 panel-portraits.js");
    assert.doesNotMatch(viewsSrc, /font-size\s*:/, "panel-views.js 不应写字号 CSS");
    assert.doesNotMatch(portraitsSrc, /font-size\s*:/, "panel-portraits.js 不应写字号 CSS");
  });

  it("panel-portraits.js 经 petpack://icon 取 meta/atlas，并带 CORS 匿名图片与 canvas 读取", () => {
    assert.match(portraitsSrc, /petpack:\/\/icon\//);
    assert.match(portraitsSrc, /encodeURIComponent\(packId\)/);
    assert.match(portraitsSrc, /meta\.json/);
    assert.match(portraitsSrc, /atlas\.webp/);
    assert.match(portraitsSrc, /crossOrigin\s*=\s*['"]anonymous['"]/);
    assert.match(portraitsSrc, /getImageData\(/);
    assert.match(portraitsSrc, /toDataURL\(\s*['"]image\/webp['"]/);
    assert.match(portraitsSrc, /CONCURRENCY\s*=\s*3/);
    assert.match(portraitsSrc, /DEBOUNCE_MS\s*=\s*80/);
    // 大图集必须先预缩放再裁剪，并在用完后关闭位图/清空画布（防面板常驻数百 MB）。
    assert.match(portraitsSrc, /ATLAS_DECODE_MAX\s*=\s*128/);
    assert.match(portraitsSrc, /createImageBitmap\(blob,\s*opts\)/);
    assert.match(portraitsSrc, /resizeWidth/);
    assert.match(portraitsSrc, /resizeHeight/);
    assert.match(portraitsSrc, /bitmap\.close\(\)/);
    assert.match(portraitsSrc, /clearCanvas\(src\)/);
    assert.match(portraitsSrc, /clearCanvas\(out\)/);
  });

});
