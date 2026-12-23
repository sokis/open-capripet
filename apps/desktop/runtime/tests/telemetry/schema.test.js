"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
// 源码测试在 packages/pet-telemetry/src/schema.test.ts；这里验实际 vendored 产物。
const schema = require("../../dist/vendor/pet-telemetry.cjs");

test("normalizeConfig 收敛非法档位与过期 focus", () => {
  const cfg = schema.normalizeConfig({
    level: "turbo",
    domains: { perf: "debug", nope: "debug" },
    focus: { domain: "perf", until: "2000-01-01T00:00:00Z" },
    limits: { maxBytes: 1 },
  });
  assert.equal(cfg.level, "normal");
  assert.deepEqual(cfg.domains, { perf: "debug" });
  assert.equal(cfg.focus, null);
  assert.equal(cfg.limits.maxBytes, 1024);
});

test("effectiveLevel：focus 只在未到期时生效", () => {
  const now = Date.now();
  const cfg = schema.normalizeConfig({
    level: "normal",
    focus: { domain: "plugin", until: new Date(now + 5000).toISOString() },
  });
  assert.equal(schema.effectiveLevel("plugin", cfg, now), "debug");
  assert.equal(schema.effectiveLevel("plugin", cfg, now + 9000), "normal");
  assert.equal(schema.effectiveLevel("ui", cfg, now), "normal");
});

test("sanitizeEvent 只保留目录字段并拒绝未知事件", () => {
  const ev = schema.sanitizeEvent("assistant.notify", {
    kind: "toast",
    len: 12,
    text: "用户原文不该保留",
  });
  assert.deepEqual(ev, { kind: "toast", len: 12 });
  assert.equal(schema.sanitizeEvent("nope.event", { a: 1 }), null);
  assert.equal(schema.sanitizeEvent("assistant.scene", { from: "a", to: "b", reason: "自定义" }), null);
});

test("chat.turn 只保留计数与耗时，丢弃文本", () => {
  assert.deepEqual(
    schema.sanitizeEvent("chat.turn", { ms: 120, tools: 1, ok: true, text: "机密" }),
    { ms: 120, tools: 1, ok: true },
  );
});

test("sanitizeText 脱敏 home/userData 并截断", () => {
  const out = schema.sanitizeText("/Users/alice/Library/foo ", 40, ["/Users/alice/Library"]);
  assert.ok(!out.includes("/Users/alice"));
  assert.equal(out, "<userData>/foo");
});

test("sanitizeMetric 字段固定，不含未知字段", () => {
  const m = schema.sanitizeMetric({ fps: 60, secret: "x", seq: "a>b" });
  assert.equal(m.fps, 60);
  assert.equal(m.seq, "a>b");
  assert.equal("secret" in m, false);
});
