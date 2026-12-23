"use strict";
// 面板头像协议（petpack://icon/<packId>/…）：首帧 idle 选取、包根解析、路由与安全边界。
// 这里不启动 Electron；PackHost 构造与 handle() 路由在纯 Node 下就能跑。
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO = path.resolve(__dirname, "../../../../..");
const { ensureCore } = require("../../src/pack-load/constants.js");
ensureCore();
const { PackHost } = require("../../src/pack-load/host.js");
const { pickIdleFrame, readIconMeta, resolveIconPackRoot, isValidPackId } = require("../../src/pack-load/icons.js");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-icon-test-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function makeAtlas(overrides = {}) {
  const base = {
    format: "xpet-single-atlas",
    formatVersion: 1,
    atlas: { file: "atlas.webp", format: "webp", width: 400, height: 300 },
    frames: [
      { index: 0, state: "walk", x: 200, y: 150, w: 100, h: 100 },
      { index: 1, state: "idle", x: 10, y: 20, w: 80, h: 90 },
      { index: 2, state: "idle", x: 100, y: 20, w: 80, h: 90 },
      { index: 3, state: "sleep", x: 0, y: 0, w: 50, h: 50 },
    ],
    states: { idle: { frameStart: 2, frames: 2 }, walk: { frameStart: 0 } },
  };
  return {
    ...base,
    ...overrides,
    atlas: { ...base.atlas, ...(overrides.atlas || {}) },
  };
}

function writePack(root, id, opts = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, "sprites"), { recursive: true });
  if (opts.manifest !== false) {
    const manifest = opts.manifest || { id, name: id, version: "1.0.0" };
    fs.writeFileSync(
      path.join(dir, "pack.json"),
      typeof manifest === "string" ? manifest : JSON.stringify(manifest),
    );
  }
  if (opts.atlas !== undefined && opts.atlas !== null) {
    fs.writeFileSync(
      path.join(dir, "sprites", "atlas.json"),
      typeof opts.atlas === "string" ? opts.atlas : JSON.stringify(opts.atlas),
    );
  }
  if (opts.webp !== false) {
    fs.writeFileSync(path.join(dir, "sprites", "atlas.webp"), Buffer.from(opts.webpBytes || `WEBP:${id}`));
  }
  return dir;
}

const builtinRoot = path.join(TMP, "builtin");
const userRoot = path.join(TMP, "user");

writePack(builtinRoot, "shared", { atlas: makeAtlas() });
writePack(builtinRoot, "builtin-only", {
  atlas: makeAtlas(),
  manifest: { id: "builtin-only", name: "内置包", version: "2.0.0" },
});
// 同 id 在 userRoot 也有一份：builtinRoot 优先（与 listPacks 的遍历顺序一致）。
writePack(userRoot, "shared", { atlas: makeAtlas({ atlas: { width: 500, height: 400 } }), webpBytes: "USER-WEBP" });
writePack(userRoot, "user-only", {
  atlas: makeAtlas({ atlas: { width: 600, height: 500 } }),
  manifest: { id: "user-only", name: "User", version: "0.3.0" },
  webpBytes: "USER-ONLY-WEBP",
});
writePack(userRoot, "nopack", { manifest: false, atlas: makeAtlas() });
writePack(userRoot, "noatlas", { atlas: null });
writePack(userRoot, "nowebp", { atlas: makeAtlas(), webp: false });
writePack(userRoot, "badjson", { atlas: "{not json" });
writePack(userRoot, "badframe", {
  atlas: makeAtlas({
    frames: [{ index: 0, state: "idle", x: 350, y: 10, w: 80, h: 90 }],
    states: { idle: { frameStart: 0 } },
  }),
});
writePack(userRoot, "wrongsheet", { atlas: makeAtlas({ atlas: { file: "atlas.png" } }) });
writePack(userRoot, "floatframe", {
  atlas: makeAtlas({
    frames: [{ index: 0, state: "idle", x: 1.5, y: 0, w: 10, h: 10 }],
    states: { idle: { frameStart: 0 } },
  }),
});

let symlinkOk = true;
try {
  fs.symlinkSync(path.join(userRoot, "user-only"), path.join(userRoot, "linked-pack"));
  fs.mkdirSync(path.join(userRoot, "symlink-atlas", "sprites"), { recursive: true });
  fs.writeFileSync(
    path.join(userRoot, "symlink-atlas", "pack.json"),
    JSON.stringify({ id: "symlink-atlas", name: "symlink", version: "1.0.0" }),
  );
  fs.symlinkSync(
    path.join(userRoot, "user-only", "sprites", "atlas.json"),
    path.join(userRoot, "symlink-atlas", "sprites", "atlas.json"),
  );
  fs.writeFileSync(path.join(userRoot, "symlink-atlas", "sprites", "atlas.webp"), "SYMLINK-WEBP");
  fs.mkdirSync(path.join(userRoot, "symlink-sprites"), { recursive: true });
  fs.writeFileSync(
    path.join(userRoot, "symlink-sprites", "pack.json"),
    JSON.stringify({ id: "symlink-sprites", name: "symlink", version: "1.0.0" }),
  );
  fs.symlinkSync(path.join(userRoot, "user-only", "sprites"), path.join(userRoot, "symlink-sprites", "sprites"));
} catch {
  symlinkOk = false;
}

const host = new PackHost({
  builtinRoot,
  userRoot,
  getState: () => ({}),
  patchState: () => {},
});

function request(url, method = "GET") {
  return host.handle({ method, url });
}

describe("pickIdleFrame：首帧 idle 选取", () => {
  it("优先用 states.idle.frameStart 指向的帧", () => {
    assert.deepEqual(pickIdleFrame(makeAtlas()), { x: 100, y: 20, w: 80, h: 90 });
  });

  it("frameStart 非法时退到第一条 state==='idle' 的帧", () => {
    for (const frameStart of [99, -1, "2", 1.5, null, undefined]) {
      const atlas = makeAtlas({ states: { idle: { frameStart } } });
      assert.deepEqual(pickIdleFrame(atlas), { x: 10, y: 20, w: 80, h: 90 }, `frameStart=${String(frameStart)}`);
    }
  });

  it("没有 idle 标记时退到 frames[0]", () => {
    const atlas = makeAtlas({
      frames: [{ index: 0, state: "walk", x: 0, y: 0, w: 40, h: 50 }, { index: 1, state: "sleep", x: 60, y: 0, w: 40, h: 50 }],
      states: {},
    });
    assert.deepEqual(pickIdleFrame(atlas), { x: 0, y: 0, w: 40, h: 50 });
  });

  it("首选帧越界/非正整数时继续试后续候选，全部不合法才返回 null", () => {
    const fallback = makeAtlas({
      frames: [
        { index: 0, state: "walk", x: 390, y: 0, w: 20, h: 20 }, // frameStart=0 但越界
        { index: 1, state: "idle", x: 0, y: 0, w: 20, h: 20 }, // 合法 idle
      ],
      states: { idle: { frameStart: 0 } },
    });
    assert.deepEqual(pickIdleFrame(fallback), { x: 0, y: 0, w: 20, h: 20 });

    const allBad = makeAtlas({
      frames: [{ index: 0, state: "idle", x: 0, y: 0, w: 0, h: 20 }],
      states: { idle: { frameStart: 0 } },
    });
    assert.equal(pickIdleFrame(allBad), null);
    assert.equal(pickIdleFrame({}), null);
    assert.equal(pickIdleFrame(null), null);
  });

  it("sheet 只认 atlas.webp 且必须有正整数宽高", () => {
    assert.equal(pickIdleFrame(makeAtlas({ atlas: { file: "atlas.png" } })), null);
    assert.equal(pickIdleFrame(makeAtlas({ atlas: { width: 0 } })), null);
    assert.equal(pickIdleFrame(makeAtlas({ atlas: { height: 12.5 } })), null);
    assert.equal(pickIdleFrame(makeAtlas({ atlas: { width: undefined } })), null);
  });
});

describe("resolveIconPackRoot：builtin → user 与安全边界", () => {
  it("builtinRoot 优先，其次 userRoot，都必须带 pack.json", () => {
    assert.deepEqual(resolveIconPackRoot("shared", { builtinRoot, userRoot }), {
      root: path.join(builtinRoot, "shared"),
      builtin: true,
    });
    assert.deepEqual(resolveIconPackRoot("user-only", { builtinRoot, userRoot }), {
      root: path.join(userRoot, "user-only"),
      builtin: false,
    });
    assert.equal(resolveIconPackRoot("nopack", { builtinRoot, userRoot }), null);
    assert.equal(resolveIconPackRoot("missing", { builtinRoot, userRoot }), null);
  });

  it("非法 packId 一律拒绝（含大小写/下划线/斜杠/穿越）", () => {
    for (const bad of ["", "a", "Bad_ID", "UPPER", "ab/cd", "../shared", "..", ".", "a b", "a.b", null, undefined, 42]) {
      assert.equal(isValidPackId(bad), false, `isValidPackId(${JSON.stringify(bad)})`);
      assert.equal(resolveIconPackRoot(bad, { builtinRoot, userRoot }), null);
    }
    // 即使父目录里真有名为 evil 的包，穿越 id 也不会被解析。
    writePack(TMP, "evil", { atlas: makeAtlas() });
    assert.equal(resolveIconPackRoot("../evil", { builtinRoot, userRoot }), null);
  });

  it("不跟随符号链接目录", (t) => {
    if (!symlinkOk) return t.skip("当前环境无法创建符号链接");
    assert.equal(resolveIconPackRoot("linked-pack", { builtinRoot, userRoot }), null);
  });
});

describe("readIconMeta：元数据形状与坏包拒绝", () => {
  it("返回 { ok, packId, frame, sheet }，frame 取 idle 首帧", () => {
    assert.deepEqual(readIconMeta(path.join(builtinRoot, "shared"), "shared"), {
      ok: true,
      packId: "shared",
      frame: { x: 100, y: 20, w: 80, h: 90 },
      sheet: { file: "atlas.webp", width: 400, height: 300 },
    });
  });

  it("缺/坏 atlas、缺 webp、错 sheet 名、越界帧、非整数帧都返回 null", () => {
    assert.equal(readIconMeta(path.join(userRoot, "noatlas"), "noatlas"), null);
    assert.equal(readIconMeta(path.join(userRoot, "nowebp"), "nowebp"), null);
    assert.equal(readIconMeta(path.join(userRoot, "badjson"), "badjson"), null);
    assert.equal(readIconMeta(path.join(userRoot, "badframe"), "badframe"), null);
    assert.equal(readIconMeta(path.join(userRoot, "wrongsheet"), "wrongsheet"), null);
    assert.equal(readIconMeta(path.join(userRoot, "floatframe"), "floatframe"), null);
    assert.equal(readIconMeta(path.join(userRoot, "missing"), "missing"), null);
    assert.equal(readIconMeta(path.join(builtinRoot, "shared"), "BAD_ID"), null);
  });

  it("atlas 文件是符号链接时拒绝", (t) => {
    if (!symlinkOk) return t.skip("当前环境无法创建符号链接");
    assert.equal(readIconMeta(path.join(userRoot, "symlink-atlas"), "symlink-atlas"), null);
  });

  it("sprites 目录是符号链接时拒绝（meta 与 atlas 都 404）", async (t) => {
    if (!symlinkOk) return t.skip("当前环境无法创建符号链接");
    assert.equal(readIconMeta(path.join(userRoot, "symlink-sprites"), "symlink-sprites"), null);
    assert.equal((await request("petpack://icon/symlink-sprites/meta.json")).status, 404);
    assert.equal((await request("petpack://icon/symlink-sprites/atlas.webp")).status, 404);
  });

  it("真实内置包 capricorn：取到首帧 idle 且落在 sheet 内", () => {
    const packRoot = path.join(REPO, "packs", "capricorn");
    const atlas = JSON.parse(fs.readFileSync(path.join(packRoot, "sprites", "atlas.json"), "utf8"));
    const meta = readIconMeta(packRoot, "capricorn");
    assert.ok(meta, "capricorn 应可读出 icon 元数据");
    assert.equal(meta.ok, true);
    assert.equal(meta.packId, "capricorn");
    assert.equal(meta.sheet.file, "atlas.webp");
    assert.equal(meta.sheet.width, atlas.atlas.width);
    assert.equal(meta.sheet.height, atlas.atlas.height);
    const start = atlas.states.idle.frameStart;
    const expected = atlas.frames[start];
    assert.deepEqual(meta.frame, { x: expected.x, y: expected.y, w: expected.w, h: expected.h });
    assert.ok(meta.frame.x + meta.frame.w <= meta.sheet.width);
    assert.ok(meta.frame.y + meta.frame.h <= meta.sheet.height);
  });
});

describe("petpack://icon 路由", () => {
  it("meta.json：200 JSON + CORS 头，builtin 优先", async () => {
    const res = await request("petpack://icon/shared/meta.json");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), {
      ok: true,
      packId: "shared",
      frame: { x: 100, y: 20, w: 80, h: 90 },
      sheet: { file: "atlas.webp", width: 400, height: 300 },
    });
  });

  it("userRoot 的包也能取；atlas.webp 原样返回字节 + image/webp", async () => {
    const metaRes = await request("petpack://icon/user-only/meta.json");
    assert.equal(metaRes.status, 200);
    assert.deepEqual(await metaRes.json(), {
      ok: true,
      packId: "user-only",
      frame: { x: 100, y: 20, w: 80, h: 90 },
      sheet: { file: "atlas.webp", width: 600, height: 500 },
    });

    const atlasRes = await request("petpack://icon/user-only/atlas.webp");
    assert.equal(atlasRes.status, 200);
    assert.equal(atlasRes.headers.get("content-type"), "image/webp");
    assert.equal(atlasRes.headers.get("access-control-allow-origin"), "*");
    assert.equal(Buffer.from(await atlasRes.arrayBuffer()).toString("utf8"), "USER-ONLY-WEBP");
  });

  it("非 GET 405；未知包/非法 id/越界帧/坏包/错误文件 404", async () => {
    assert.equal((await request("petpack://icon/shared/meta.json", "POST")).status, 405);
    assert.equal((await request("petpack://icon/shared/atlas.webp", "HEAD")).status, 405);

    for (const url of [
      "petpack://icon/missing/meta.json",
      "petpack://icon/nopack/meta.json",
      "petpack://icon/noatlas/meta.json",
      "petpack://icon/nowebp/meta.json",
      "petpack://icon/nowebp/atlas.webp",
      "petpack://icon/badjson/meta.json",
      "petpack://icon/badframe/meta.json",
      "petpack://icon/badjson/atlas.webp",
      "petpack://icon/badframe/atlas.webp",
      "petpack://icon/Bad_ID/meta.json",
      "petpack://icon/shared/pack.json",
      "petpack://icon/shared/sprites/atlas.json",
      "petpack://icon/shared/sprites%2Fatlas.json",
      "petpack://icon/shared/",
      "petpack://icon/shared/meta.json/extra",
      "petpack://icon/..%2Fshared/meta.json",
      "petpack://icon/shared/..%2Fpack.json",
      "petpack://icon/..%2F..%2Fetc/meta.json",
      "petpack://icon/%2e%2e/meta.json",
      "petpack://icon/../active/config.json",
      "petpack://other/shared/meta.json",
    ]) {
      const res = await request(url);
      assert.equal(res.status, 404, `${url} 应 404，实际 ${res.status}`);
    }
  });

  it("active 宿主行为不变：config.json 仍走 active", async () => {
    host.config = { version: 7, packName: "测试包" };
    const res = await request("petpack://active/config.json");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await res.json(), { version: 7, packName: "测试包" });
    assert.equal((await request("petpack://active/unknown.json")).status, 404);
    assert.equal((await request("petpack://active/config.json", "POST")).status, 405);
  });

  it("真实内置 capricorn 包：meta 路由可用", async () => {
    const realHost = new PackHost({
      builtinRoot: path.join(REPO, "packs"),
      userRoot: path.join(TMP, "empty-user"),
      getState: () => ({}),
      patchState: () => {},
    });
    const res = await realHost.handle({ method: "GET", url: "petpack://icon/capricorn/meta.json" });
    assert.equal(res.status, 200);
    const meta = await res.json();
    assert.equal(meta.ok, true);
    assert.equal(meta.packId, "capricorn");
    assert.equal(meta.sheet.file, "atlas.webp");
    assert.ok(meta.frame.w > 0 && meta.frame.h > 0);
    assert.ok(meta.frame.x + meta.frame.w <= meta.sheet.width);
    assert.ok(meta.frame.y + meta.frame.h <= meta.sheet.height);
  });
});
