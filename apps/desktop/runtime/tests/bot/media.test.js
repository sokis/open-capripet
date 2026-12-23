"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  pickImageFile, readImageFile, detectImageMime,
  MAX_SOURCE_BYTES, MAX_DATA_CHARS, MAX_EDGE, JPEG_QUALITY,
} = require("../../src/bot/media.js");

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_MAGIC = Buffer.concat([
  Buffer.from("RIFF", "ascii"), Buffer.from([0x24, 0x00, 0x00, 0x00]), Buffer.from("WEBP", "ascii"),
]);
const pngBytes = () => Buffer.concat([PNG_MAGIC, Buffer.from("payload")]);
const jpegBytes = () => Buffer.concat([JPEG_MAGIC, Buffer.from("payload")]);
const webpBytes = () => Buffer.concat([WEBP_MAGIC, Buffer.from("payload")]);

function tmpDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-media-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFile(dir, name, buf) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, buf);
  return file;
}

/** 假 NativeImage：记录调用，按需返回尺寸 / 字节 / resize 结果。 */
function fakeImage(opts = {}) {
  const state = {
    width: opts.width === undefined ? 400 : opts.width,
    height: opts.height === undefined ? 300 : opts.height,
    empty: !!opts.empty,
    png: opts.png === undefined ? Buffer.from("fake-png") : opts.png,
    jpeg: opts.jpeg === undefined ? Buffer.from("fake-jpeg") : opts.jpeg,
    resize: typeof opts.resize === "function" ? opts.resize : null,
  };
  const calls = { getSize: 0, isEmpty: 0, toPNG: 0, toJPEG: [], resize: [] };
  const image = {
    calls,
    getSize() { calls.getSize += 1; return { width: state.width, height: state.height }; },
    isEmpty() { calls.isEmpty += 1; return state.empty; },
    toPNG() { calls.toPNG += 1; return typeof state.png === "function" ? state.png() : state.png; },
    toJPEG(quality) { calls.toJPEG.push(quality); return typeof state.jpeg === "function" ? state.jpeg(quality) : state.jpeg; },
    resize(o) {
      calls.resize.push(o);
      if (state.resize) return state.resize(o, image, state);
      return image;
    },
  };
  return image;
}

/** 假 nativeImage 模块：createFromBuffer 记录入参并返回给定图像（或工厂结果）。 */
function fakeNativeImage(factory) {
  const calls = [];
  return {
    calls,
    nativeImage: {
      createFromBuffer(buf) {
        calls.push(buf);
        return typeof factory === "function" ? factory(buf) : factory;
      },
    },
  };
}

function fakeWindow(name, { visible = true, destroyed = false } = {}) {
  return { name, isVisible: () => visible, isDestroyed: () => destroyed };
}

describe("媒体：图片识别与读取", () => {
  it("detectImageMime 只看文件头：PNG / JPEG / WebP，其余为空", () => {
    assert.equal(detectImageMime(pngBytes()), "image/png");
    assert.equal(detectImageMime(jpegBytes()), "image/jpeg");
    assert.equal(detectImageMime(webpBytes()), "image/webp");
    assert.equal(detectImageMime(Buffer.from("GIF89a")), "");
    assert.equal(detectImageMime(Buffer.from("RIFF1234WAVE")), "");
    assert.equal(detectImageMime(Buffer.from("RIFFxxxxWEB")), "", "WebP 头不足 12 字节不认");
    assert.equal(detectImageMime(Buffer.alloc(0)), "");
    assert.equal(detectImageMime(null), "");
  });

  it("小 PNG 保留 PNG；小 JPEG 走 toJPEG(82)；WebP 校验通过但重编码为 JPEG；输出字段/字节一致", async (t) => {
    const dir = tmpDir(t);

    // PNG
    const pngOut = Buffer.from("png-bytes-from-nativeImage");
    const pngImg = fakeImage({ width: 640, height: 480, png: pngOut });
    const pngNi = fakeNativeImage(pngImg);
    const pngFile = writeFile(dir, "photo.png", pngBytes());
    const pngRes = await readImageFile(pngFile, { nativeImage: pngNi.nativeImage });
    assert.deepEqual(pngRes, {
      ok: true,
      name: "photo.png",
      mimeType: "image/png",
      width: 640,
      height: 480,
      data: pngOut.toString("base64"),
      bytes: pngOut.length,
    });
    assert.deepEqual(Object.keys(pngRes).sort(), ["bytes", "data", "height", "mimeType", "name", "ok", "width"]);
    assert.equal(Buffer.from(pngRes.data, "base64").toString("utf8"), "png-bytes-from-nativeImage");
    assert.equal(pngNi.calls.length, 1);
    assert.deepEqual(pngNi.calls[0], pngBytes());
    assert.equal(pngImg.calls.toPNG, 1);
    assert.deepEqual(pngImg.calls.toJPEG, []);
    assert.deepEqual(pngImg.calls.resize, []);

    // JPEG（扩展名大小写不敏感，.jpeg 也可以）
    const jpgOut = Buffer.from("jpeg-bytes-from-nativeImage");
    const jpgImg = fakeImage({ width: 800, height: 600, png: Buffer.from("unused"), jpeg: jpgOut });
    const jpgFile = writeFile(dir, "photo.JPG", jpegBytes());
    const jpgRes = await readImageFile(jpgFile, { nativeImage: fakeNativeImage(jpgImg).nativeImage });
    assert.equal(jpgRes.ok, true);
    assert.equal(jpgRes.name, "photo.JPG");
    assert.equal(jpgRes.mimeType, "image/jpeg");
    assert.equal(jpgRes.width, 800);
    assert.equal(jpgRes.height, 600);
    assert.equal(jpgRes.data, jpgOut.toString("base64"));
    assert.equal(jpgRes.bytes, jpgOut.length);
    assert.deepEqual(jpgImg.calls.toJPEG, [JPEG_QUALITY]);
    assert.equal(jpgImg.calls.toPNG, 0, "JPEG 不需要先编码 PNG");

    const jpegFile = writeFile(dir, "photo.jpeg", jpegBytes());
    assert.equal((await readImageFile(jpegFile, { nativeImage: fakeNativeImage(fakeImage()).nativeImage })).ok, true);

    // WebP：magic 通过，nativeImage 解码后重编码为 JPEG（结果 mimeType 以实际编码为准）
    const webpOut = Buffer.from("webp-to-jpeg");
    const webpImg = fakeImage({ width: 500, height: 400, jpeg: webpOut });
    const webpFile = writeFile(dir, "photo.webp", webpBytes());
    const webpRes = await readImageFile(webpFile, { nativeImage: fakeNativeImage(webpImg).nativeImage });
    assert.equal(webpRes.ok, true);
    assert.equal(webpRes.name, "photo.webp");
    assert.equal(webpRes.mimeType, "image/jpeg");
    assert.equal(webpRes.data, webpOut.toString("base64"));
    assert.deepEqual(webpImg.calls.toJPEG, [JPEG_QUALITY]);
  });

  it("扩展名与文件头必须匹配：未知扩展名、伪装、空文件、坏头、解码为空都报 E_PICK_BAD_IMAGE", async (t) => {
    const dir = tmpDir(t);
    const ni = fakeNativeImage(fakeImage()).nativeImage;
    const badCases = [
      ["photo.gif", pngBytes()],
      ["photo.txt", pngBytes()],
      ["photo", pngBytes()],
      ["photo.png", jpegBytes()],
      ["photo.jpg", pngBytes()],
      ["photo.jpeg", Buffer.from("not an image")],
      ["photo.webp", Buffer.from("RIFF1234WAVE")],
      ["photo.webp", Buffer.from("RIFFxxxxWEB")],
      ["photo.jpg", Buffer.from([0xff, 0xd8, 0x00, 0x00])],
      ["photo.png", Buffer.alloc(0)],
      ["photo.png", pngBytes().subarray(0, 4)],
      ["photo.png", Buffer.from("hello world")],
    ];
    for (const [name, bytes] of badCases) {
      const file = writeFile(dir, name, bytes);
      const res = await readImageFile(file, { nativeImage: ni });
      assert.equal(res.ok, false, `${name} 应拒绝`);
      assert.equal(res.code, "E_PICK_BAD_IMAGE", `${name} 应报 E_PICK_BAD_IMAGE`);
      assert.equal(typeof res.message, "string");
      assert.equal(typeof res.data, "undefined");
    }

    const file = writeFile(dir, "blank.png", pngBytes());
    // decode 出空图
    assert.equal((await readImageFile(file, { nativeImage: fakeNativeImage(fakeImage({ empty: true })).nativeImage })).code, "E_PICK_BAD_IMAGE");
    // createFromBuffer 抛错 / 返回空
    assert.equal((await readImageFile(file, { nativeImage: { createFromBuffer() { throw new Error("boom"); } } })).code, "E_PICK_BAD_IMAGE");
    assert.equal((await readImageFile(file, { nativeImage: { createFromBuffer: () => null } })).code, "E_PICK_BAD_IMAGE");
    // 解出来尺寸为 0（坏图）
    const zeroNi = fakeNativeImage(fakeImage({ width: 0, height: 0 })).nativeImage;
    assert.equal((await readImageFile(file, { nativeImage: zeroNi })).code, "E_PICK_BAD_IMAGE");
    // 编码失败（toPNG/toJPEG 都拿不到字节）
    const badEnc = fakeImage({ png: Buffer.alloc(0), jpeg: Buffer.alloc(0) });
    assert.equal((await readImageFile(file, { nativeImage: fakeNativeImage(badEnc).nativeImage })).code, "E_PICK_BAD_IMAGE");
  });

  it("缺失 / 目录 / 读取失败 → E_PICK_READ；>20MB → E_PICK_TOO_LARGE（不读不解码）；非法参数与缺依赖", async (t) => {
    const dir = tmpDir(t);
    const ni = fakeNativeImage(fakeImage()).nativeImage;
    assert.equal((await readImageFile(path.join(dir, "missing.png"), { nativeImage: ni })).code, "E_PICK_READ");

    fs.mkdirSync(path.join(dir, "folder.png"));
    assert.equal((await readImageFile(path.join(dir, "folder.png"), { nativeImage: ni })).code, "E_PICK_READ");

    // 注入 fs：读失败 → E_PICK_READ，日志里不能出现路径
    const png = writeFile(dir, "any.png", pngBytes());
    const brokenFs = {
      statSync: () => ({ size: 10, isFile: () => true }),
      readFileSync: () => { const e = new Error("EACCES"); e.code = "EACCES"; throw e; },
    };
    const logs = [];
    assert.equal((await readImageFile(png, { fs: brokenFs, nativeImage: ni, log: (m) => logs.push(String(m)) })).code, "E_PICK_READ");
    assert.ok(logs.length > 0, "读失败留一条通用日志");
    assert.equal(logs.some((m) => m.includes(png) || m.includes(dir) || m.includes("EACCES")), false, "日志不带路径/底层错误");

    // 超 20MB：用 stat 大小模拟，读取与解码都不该发生
    let readCalls = 0;
    let decodeCalls = 0;
    const hugeFs = {
      statSync: () => ({ size: MAX_SOURCE_BYTES + 1, isFile: () => true }),
      readFileSync: () => { readCalls += 1; return pngBytes(); },
    };
    const hugeNi = { createFromBuffer: () => { decodeCalls += 1; return fakeImage(); } };
    const huge = await readImageFile(png, { fs: hugeFs, nativeImage: hugeNi });
    assert.equal(huge.ok, false);
    assert.equal(huge.code, "E_PICK_TOO_LARGE");
    assert.equal(readCalls, 0, "超限文件不读入内存");
    assert.equal(decodeCalls, 0, "超限文件不解码");

    // 非法 file 参数
    for (const bad of [null, undefined, "", "   ", 42, {}, "a\0b.png"]) {
      const res = await readImageFile(bad, { nativeImage: ni });
      assert.equal(res.ok, false, String(bad));
      assert.equal(res.code, "E_PICK_BAD_IMAGE", String(bad));
    }
    // 没有 nativeImage（或注入对象不对）→ E_PICK_UNAVAILABLE；deps 为 null 也不 throw
    assert.equal((await readImageFile(png, { fs, path })).code, "E_PICK_UNAVAILABLE");
    assert.equal((await readImageFile(png, { nativeImage: {} })).code, "E_PICK_UNAVAILABLE");
    assert.equal((await readImageFile(png, null)).code, "E_PICK_UNAVAILABLE");
  });

  it("长边 >1280：resize({width,height,quality:'good'}) 后编码 JPEG 82，尺寸/字节以结果为准", async (t) => {
    const dir = tmpDir(t);
    const file = writeFile(dir, "big.png", pngBytes());
    const jpegOut = Buffer.from("resized-jpeg-bytes");
    const resized = fakeImage({ width: 1280, height: 853, jpeg: jpegOut });
    const original = fakeImage({
      width: 3000, height: 2000, png: Buffer.from("original-png-bytes"),
      resize: (o) => resized,
    });
    const res = await readImageFile(file, { nativeImage: fakeNativeImage(original).nativeImage });
    assert.equal(res.ok, true);
    assert.equal(res.mimeType, "image/jpeg");
    assert.equal(res.width, 1280);
    assert.equal(res.height, 853);
    assert.equal(res.bytes, jpegOut.length);
    assert.equal(res.data, jpegOut.toString("base64"));
    assert.equal(res.data.length <= MAX_DATA_CHARS, true);
    assert.deepEqual(original.calls.resize, [{ width: 1280, height: 853, quality: "good" }]);
    assert.deepEqual(resized.calls.toJPEG, [JPEG_QUALITY]);
    assert.equal(original.calls.toPNG, 1);
    assert.equal(original.calls.toJPEG.length, 0, "原图是 PNG：先 toPNG，缩后转 JPEG");
  });

  it("小尺寸但 PNG base64 偏大（>1.1MB）也会 resize+JPEG；压不下来才 E_PICK_TOO_LARGE，且重试有上限", async (t) => {
    const dir = tmpDir(t);
    const file = writeFile(dir, "noisy.png", pngBytes());

    // 1,000,000 原始字节 → base64 1,333,336 字符，已超硬上限；缩后的小 JPEG 能救回
    const bigPng = Buffer.alloc(1_000_000, 0x07);
    const smallJpeg = Buffer.from("compressed-jpeg");
    const resizedOk = fakeImage({ width: 400, height: 300, jpeg: smallJpeg });
    const original = fakeImage({ width: 400, height: 300, png: bigPng, resize: () => resizedOk });
    const ok = await readImageFile(file, { nativeImage: fakeNativeImage(original).nativeImage });
    assert.equal(ok.ok, true);
    assert.equal(ok.mimeType, "image/jpeg");
    assert.equal(ok.width, 400);
    assert.equal(ok.height, 300);
    assert.equal(ok.bytes, smallJpeg.length);
    assert.equal(ok.data.length <= MAX_DATA_CHARS, true);
    assert.deepEqual(original.calls.resize, [{ width: 400, height: 300, quality: "good" }]);
    assert.deepEqual(resizedOk.calls.toJPEG, [JPEG_QUALITY]);

    // 缩完仍 > 1.2M base64 字符 → E_PICK_TOO_LARGE
    const hugeJpeg = Buffer.alloc(1_000_000, 0x02);
    const stubborn = fakeImage({
      width: 3000, height: 2000, png: Buffer.from("orig"),
      resize: () => fakeImage({ width: 1280, height: 853, jpeg: hugeJpeg }),
    });
    const failRes = await readImageFile(file, { nativeImage: fakeNativeImage(stubborn).nativeImage });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.code, "E_PICK_TOO_LARGE");
    assert.ok(stubborn.calls.resize.length >= 2, "仍超标会继续缩");
    assert.ok(stubborn.calls.resize.length <= 3, "但重试有上限");
    assert.ok(stubborn.calls.resize.every((o) => o.quality === "good" && o.width <= MAX_EDGE && o.height <= MAX_EDGE));

    // resize 失败 / 返回空：超大尺寸原图不能蒙混过关
    const noResize = fakeImage({ width: 3000, height: 2000, png: Buffer.from("orig"), resize: () => null });
    assert.equal((await readImageFile(file, { nativeImage: fakeNativeImage(noResize).nativeImage })).code, "E_PICK_TOO_LARGE");
    const throwResize = fakeImage({ width: 3000, height: 2000, png: Buffer.from("orig"), resize: () => { throw new Error("resize failed"); } });
    assert.equal((await readImageFile(file, { nativeImage: fakeNativeImage(throwResize).nativeImage })).code, "E_PICK_TOO_LARGE");
  });

  it("不把路径或图片字节写进日志；成功结果里只有 basename", async (t) => {
    const dir = tmpDir(t);
    const secret = Buffer.from("super-secret-image-bytes");
    const ni = fakeNativeImage(fakeImage({ png: secret })).nativeImage;
    const missingLogs = [];
    const missing = path.join(dir, "private-missing-name.png");
    const miss = await readImageFile(missing, { nativeImage: ni, log: (m) => missingLogs.push(String(m)) });
    assert.equal(miss.code, "E_PICK_READ");
    assert.equal(missingLogs.some((m) => m.includes("private-missing-name") || m.includes(dir)), false);

    const file = writeFile(dir, "private-photo.png", pngBytes());
    const okLogs = [];
    const ok = await readImageFile(file, { nativeImage: ni, log: (m) => okLogs.push(String(m)) });
    assert.equal(ok.ok, true);
    assert.deepEqual(okLogs, [], "成功不发日志");
    assert.equal(ok.name, "private-photo.png");
    assert.equal(JSON.stringify(ok).includes(dir), false, "结果里不能有绝对路径");
    assert.equal(JSON.stringify(miss).includes(dir), false);
    assert.equal(JSON.stringify(ok).includes(secret.toString("utf8")), false);
  });
});

describe("媒体：用户选择图片", () => {
  it("取消/没选文件/空结果 → E_PICK_CANCELLED；先 app.focus({steal:true})，再以父窗口+约定参数弹框，且不解码", async (t) => {
    const parent = fakeWindow("panel");
    const events = [];
    const dialogCalls = [];
    const appCalls = [];
    const dialog = {
      async showOpenDialog(p, o) {
        events.push("dialog");
        dialogCalls.push({ parent: p, options: o });
        return { canceled: true, filePaths: [] };
      },
    };
    const app = { focus(o) { events.push("focus"); appCalls.push(o); } };
    const BrowserWindow = { getFocusedWindow: () => parent, getAllWindows: () => [] };
    const fakeNi = fakeNativeImage(fakeImage());
    const res = await pickImageFile({ dialog, app, BrowserWindow, nativeImage: fakeNi.nativeImage, fs, path });
    assert.equal(res.ok, false);
    assert.equal(res.code, "E_PICK_CANCELLED");
    assert.equal(typeof res.message, "string");
    assert.deepEqual(events, ["focus", "dialog"], "先把应用激活，再弹选择框");
    assert.deepEqual(appCalls, [{ steal: true }]);
    assert.equal(dialogCalls.length, 1);
    assert.equal(dialogCalls[0].parent, parent);
    assert.deepEqual(dialogCalls[0].options, {
      title: "选择要发给模型的图片",
      properties: ["openFile"],
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });

    // 没选文件（不论 canceled 标记）都按取消；取消时绝不解码
    for (const r of [{ canceled: false, filePaths: [] }, null, undefined, { canceled: true, filePaths: ["/nope.png"] }, { filePaths: [42] }]) {
      const d = { async showOpenDialog() { return r; } };
      const out = await pickImageFile({ dialog: d, app, BrowserWindow, nativeImage: fakeNi.nativeImage });
      assert.equal(out.ok, false, JSON.stringify(r));
      assert.equal(out.code, "E_PICK_CANCELLED", JSON.stringify(r));
    }
    assert.equal(fakeNi.calls.length, 0, "取消不读文件、不解码");
  });

  it("父窗口：优先聚焦窗口，否则第一个可见未销毁窗口；无窗口传 undefined；选中文件后读出图片", async (t) => {
    const dir = tmpDir(t);
    const file = writeFile(dir, "picked.png", pngBytes());
    const pngOut = Buffer.from("picked-png-bytes");
    const focused = fakeWindow("focused");
    const parentCalls = [];
    const dialog = {
      async showOpenDialog(p) {
        parentCalls.push(p);
        return { canceled: false, filePaths: [file] };
      },
    };
    const appCalls = [];
    const app = { focus(o) { appCalls.push(o); } };
    const BrowserWindow = { getFocusedWindow: () => focused, getAllWindows: () => [fakeWindow("other")] };
    const img = fakeImage({ width: 640, height: 480, png: pngOut });
    const fakeNi = fakeNativeImage(img);
    const res = await pickImageFile({ dialog, app, BrowserWindow, nativeImage: fakeNi.nativeImage, fs, path });
    assert.equal(res.ok, true);
    assert.equal(res.name, "picked.png");
    assert.equal(res.mimeType, "image/png");
    assert.equal(res.width, 640);
    assert.equal(res.height, 480);
    assert.equal(res.data, pngOut.toString("base64"));
    assert.equal(res.bytes, pngOut.length);
    assert.equal(parentCalls[0], focused);
    assert.deepEqual(appCalls, [{ steal: true }]);
    assert.equal(fakeNi.calls.length, 1);
    assert.deepEqual(fakeNi.calls[0], pngBytes());

    // 没有聚焦窗口：跳过已销毁、隐藏、null，取第一个可见未销毁的
    const destroyed = fakeWindow("destroyed", { destroyed: true });
    const hidden = fakeWindow("hidden", { visible: false });
    const visible = fakeWindow("visible");
    const later = fakeWindow("later");
    parentCalls.length = 0;
    const cancelDialog = {
      async showOpenDialog(p) { parentCalls.push(p); return { canceled: true, filePaths: [] }; },
    };
    const cancel = await pickImageFile({
      dialog: cancelDialog,
      app,
      BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [destroyed, hidden, null, visible, later] },
      nativeImage: fakeNi.nativeImage,
    });
    assert.equal(cancel.code, "E_PICK_CANCELLED");
    assert.equal(parentCalls[0], visible);

    // 聚焦窗口已销毁 / getFocusedWindow 抛错 → 也退回可见窗口
    parentCalls.length = 0;
    await pickImageFile({
      dialog: cancelDialog, app,
      BrowserWindow: { getFocusedWindow: () => destroyed, getAllWindows: () => [hidden, visible] },
      nativeImage: fakeNi.nativeImage,
    });
    assert.equal(parentCalls[0], visible);
    parentCalls.length = 0;
    await pickImageFile({
      dialog: cancelDialog, app,
      BrowserWindow: { getFocusedWindow: () => { throw new Error("boom"); }, getAllWindows: () => [visible] },
      nativeImage: fakeNi.nativeImage,
    });
    assert.equal(parentCalls[0], visible);

    // 一个可用窗口都没有 → 第一个参数是 undefined
    parentCalls.length = 0;
    await pickImageFile({
      dialog: cancelDialog, app,
      BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [destroyed, hidden] },
      nativeImage: fakeNi.nativeImage,
    });
    assert.equal(parentCalls.length, 1);
    assert.equal(parentCalls[0], undefined);
  });

  it("app.focus 抛错不阻断；对话框抛错 → E_PICK_UNAVAILABLE 且日志不带底层错误；失败码由 readImageFile 原样带回", async (t) => {
    const dir = tmpDir(t);
    const file = writeFile(dir, "picked.png", pngBytes());
    const BrowserWindow = { getFocusedWindow: () => null, getAllWindows: () => [] };
    const fakeNi = fakeNativeImage(fakeImage({ png: Buffer.from("ok") }));
    const events = [];
    const flakyApp = { focus() { events.push("focus"); throw new Error("cannot focus"); } };
    const dialog = { async showOpenDialog() { events.push("dialog"); return { canceled: false, filePaths: [file] }; } };
    const res = await pickImageFile({ dialog, app: flakyApp, BrowserWindow, nativeImage: fakeNi.nativeImage });
    assert.equal(res.ok, true);
    assert.deepEqual(events, ["focus", "dialog"]);

    const logs = [];
    const brokenDialog = { async showOpenDialog() { throw new Error("dialog exploded secret"); } };
    const broke = await pickImageFile({ dialog: brokenDialog, app: flakyApp, BrowserWindow, log: (m) => logs.push(String(m)) });
    assert.equal(broke.ok, false);
    assert.equal(broke.code, "E_PICK_UNAVAILABLE");
    assert.equal(typeof broke.message, "string");
    assert.equal(logs.some((m) => m.includes("dialog exploded") || m.includes("secret")), false);

    // 选中不支持的图片 → pick 返回 readImageFile 的 E_PICK_BAD_IMAGE
    const gif = writeFile(dir, "bad.gif", pngBytes());
    const gifDialog = { async showOpenDialog() { return { canceled: false, filePaths: [gif] }; } };
    const badRes = await pickImageFile({ dialog: gifDialog, BrowserWindow, nativeImage: fakeNi.nativeImage });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.code, "E_PICK_BAD_IMAGE");

    // 选了文件但没注入 nativeImage → E_PICK_UNAVAILABLE
    const noNi = await pickImageFile({ dialog, BrowserWindow });
    assert.equal(noNi.code, "E_PICK_UNAVAILABLE");

    // 没有 dialog / 没有可用的 BrowserWindow → E_PICK_UNAVAILABLE（不 throw）
    for (const args of [
      undefined, null, {}, { dialog: {} }, { dialog: { showOpenDialog() {} } },
      { dialog: { showOpenDialog() {} }, BrowserWindow: null },
      { dialog: { showOpenDialog() {} }, BrowserWindow: {} },
    ]) {
      const out = await pickImageFile(args);
      assert.equal(out.ok, false);
      assert.equal(out.code, "E_PICK_UNAVAILABLE", JSON.stringify(args));
    }
  });
});
