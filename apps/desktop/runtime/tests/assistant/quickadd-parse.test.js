"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("../../src/assistant/quickadd.js");

const at = (iso) => new Date(iso);

test("裸时刻已过午夜时顺延到次日", () => {
  const r = parse("00:10 睡觉", at("2026-12-01T23:55:00+08:00"));
  assert.equal(r.ok, true);
  assert.equal(r.iso, "2026-12-02T00:10:00");
});

test("相对时长跨午夜", () => {
  const r = parse("20分钟后 喝水", at("2026-12-01T23:50:00+08:00"));
  assert.equal(r.ok, true);
  assert.equal(r.iso, "2026-12-02T00:10:00");
});

test("超长标题截到 60 字而不是丢事件", () => {
  const r = parse(`40分钟后 ${"字".repeat(100)}`, at("2026-12-02T09:00:00+08:00"));
  assert.equal(r.ok, true);
  assert.equal(r.title.length, 60);
});

test("只有时间没有标题时报错，不造空事件", () => {
  const r = parse("40分钟后", at("2026-12-02T09:00:00+08:00"));
  assert.equal(r.ok, false);
  assert.equal(r.error, "no-title");
});

test("时段与小时矛盾时不猜测，返回 no-time-found", () => {
  const r = parse("上午15点 开会", at("2026-12-02T09:00:00+08:00"));
  assert.equal(r.ok, false);
  assert.equal(r.error, "no-time-found");
});
