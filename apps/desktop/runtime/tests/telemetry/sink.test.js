"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSink } = require("../../src/telemetry/sink.js");

test("sink 环形快照与 JSONL 滚动", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-sink-"));
  const sink = createSink({ dir, maxBytes: 1024 });
  try {
    sink.record({ v: 1, at: 1, kind: "metric", fps: 60 }, { write: true });
    assert.equal(sink.snapshot().metrics.fps, 60);
    for (let i = 0; i < 40; i++) {
      sink.record({ v: 1, at: i, kind: "event", type: "ui.interaction", kind2: "click", pad: "x".repeat(60) }, { write: true });
    }
    assert.ok(sink.snapshot().events.length > 0);
    await new Promise((resolve) => sink.close(resolve));
    const prev = `${path.join(dir, "current.jsonl")}.1`;
    assert.equal(fs.existsSync(prev), true, "应发生滚动");
    const files = ["current.jsonl", "current.jsonl.1"].map((f) => path.join(dir, f));
    let parsed = 0;
    for (const f of files) {
      if (!fs.existsSync(f)) continue;
      for (const line of fs.readFileSync(f, "utf8").split("\n").filter(Boolean)) {
        JSON.parse(line);
        parsed += 1;
      }
    }
    assert.ok(parsed > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sink 拒绝超长记录但不抛异常", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-sink-"));
  const sink = createSink({ dir, maxRecordBytes: 64 });
  try {
    assert.equal(sink.record({ v: 1, kind: "event", pad: "x".repeat(200) }, { write: true }), false);
    assert.equal(sink.counters.oversized, 1);
  } finally {
    await new Promise((resolve) => sink.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
