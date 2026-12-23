"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const url = pathToFileURL(
  path.join(__dirname, "../../dist/vendor/renderer/pet-policy.js"),
).href;

describe("semantic-policy", () => {
  it("对话节拍只在包定义了对应动画时给出语义态", async () => {
    const m = await import(url);
    const all = () => true;
    const none = () => false;
    assert.equal(m.desiredSemanticForBeat("sent", all), "working");
    assert.equal(m.desiredSemanticForBeat("listening", all), "working");
    assert.equal(m.desiredSemanticForBeat("thinking", all), "working");
    assert.equal(m.desiredSemanticForBeat("open", all), "waiting");
    assert.equal(m.desiredSemanticForBeat("closed", all), null);
    assert.equal(m.desiredSemanticForBeat(null, all), null);
    // 老包没有语义动画：保持原有行为，不强行回退到 interact 等
    assert.equal(m.desiredSemanticForBeat("sent", none), null);
    assert.equal(m.desiredSemanticForBeat("listening", none), null);
    assert.equal(m.desiredSemanticForBeat("open", none), null);
  });

  it("failed 保持期内其他事件不覆盖，过点后释放", async () => {
    const m = await import(url);
    assert.equal(m.shouldKeepFailedHold("working", 2000, 1000), true);
    assert.equal(m.shouldKeepFailedHold("review", 2000, 1000), true);
    assert.equal(m.shouldKeepFailedHold("failed", 2000, 1000), false);
    assert.equal(m.shouldKeepFailedHold("working", 2000, 2001), false);
  });

  it("waiting 只保持一个安顿窗口（与面板打开的 4s 暂停对齐），避免常开面板锁死漫游", async () => {
    const m = await import(url);
    assert.equal(m.WAITING_HOLD_MS, 4000);
    assert.ok(m.FAILED_HOLD_MS > 0 && m.FAILED_HOLD_MS < m.WAITING_HOLD_MS);
  });
});
