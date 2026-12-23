// telemetry/sink.js — 宿主中介的落盘与快照能力（仅内置 telemetry 插件可用）。
// 热路径只做 O(1) 入环 + 写流排队；没有同步写、没有全量序列化。
"use strict";
const fs = require("fs");
const path = require("path");
const { LIMITS, SCHEMA_VERSION } = require("../../dist/vendor/pet-telemetry.cjs");

function createSink(opts = {}) {
  const dir = opts.dir || path.join(process.cwd(), "telemetry");
  const file = opts.file || path.join(dir, "current.jsonl");
  const previous = `${file}.1`;
  let maxBytes = opts.maxBytes || LIMITS.maxBytes;
  const maxRecordBytes = opts.maxRecordBytes || LIMITS.maxRecordBytes;
  const bufferBytes = opts.streamBufferBytes || LIMITS.streamBufferBytes;
  const metricRing = opts.metricRing || LIMITS.metricRing;
  const eventRing = opts.eventRing || LIMITS.eventRing;

  const metrics = [];
  const events = [];
  let stream = null;
  let bytes = 0;
  let lastMetric = null;
  const counters = { writes: 0, droppedWrite: 0, oversized: 0, rotations: 0 };

  fs.mkdirSync(dir, { recursive: true });

  const open = () => {
    // 写流是异步的：先同步确保文件存在，滚动 rename 才不会 ENOENT。
    try { if (!fs.existsSync(file)) fs.writeFileSync(file, ""); } catch { /* ignore */ }
    try { bytes = fs.statSync(file).size; } catch { bytes = 0; }
    stream = fs.createWriteStream(file, { flags: "a" });
    stream.on("error", () => { stream = null; });
  };

  const rotate = () => {
    try {
      if (stream) { stream.end(); stream = null; }
      try { fs.unlinkSync(previous); } catch { /* 没有旧文件 */ }
      fs.renameSync(file, previous);
      counters.rotations += 1;
    } catch { /* 滚动失败不阻断采集，继续追加 */ }
    open();
  };

  const push = (ring, record, cap) => {
    ring.push(record);
    if (ring.length > cap) ring.splice(0, ring.length - cap);
  };

  const record = (rec, options = {}) => {
    if (!rec || typeof rec !== "object") return false;
    let line;
    try { line = JSON.stringify(rec); } catch { return false; }
    if (Buffer.byteLength(line) > maxRecordBytes) {
      counters.oversized += 1;
      return false;
    }
    if (rec.kind === "metric") {
      lastMetric = rec;
      push(metrics, rec, metricRing);
    } else {
      push(events, rec, eventRing);
    }
    if (options.write === false) return true;

    if (!stream) open();
    if (stream.writableLength > bufferBytes) {
      counters.droppedWrite += 1;
      return true;
    }
    if (bytes + Buffer.byteLength(line) + 1 > maxBytes) rotate();
    try {
      stream.write(line + "\n");
      bytes += Buffer.byteLength(line) + 1;
      counters.writes += 1;
    } catch {
      counters.droppedWrite += 1;
    }
    return true;
  };

  // 配置里的 limits.maxBytes 可动态调整（门禁用小上限验证滚动）。
  const setLimits = (next = {}) => {
    const cap = Number(next.maxBytes);
    if (!Number.isFinite(cap)) return;
    maxBytes = Math.max(1024, Math.min(16 * 1024 * 1024, cap));
    if (bytes > maxBytes) rotate();
  };

  const snapshot = () => ({
    version: SCHEMA_VERSION,
    at: Date.now(),
    metrics: lastMetric,
    events: events.slice(-LIMITS.snapshotEvents),
    counters: { ...counters, metrics: metrics.length, events: events.length },
  });

  const close = (done) => {
    if (!stream) { if (done) done(); return; }
    const s = stream;
    stream = null;
    s.end(() => { if (done) done(); });
  };

  return { record, setLimits, snapshot, close, file, dir, counters };
}

module.exports = { createSink };
