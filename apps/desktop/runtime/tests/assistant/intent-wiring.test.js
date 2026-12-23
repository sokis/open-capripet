"use strict";
// 宿主内容触发的宠物动作必须走 action 通道（进 Intent 账本），不许退回裸 state。
// 这里证「接线还在」；行为归 --gate-assistant（card-sends-action / reminder-intent）
// 与 --gate-loop（loop-intent-source）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const HOST = path.join(__dirname, "../../src/assistant/host.js");
const read = () => fs.readFileSync(HOST, "utf8");

describe("宿主 → 宠物：action 通道", () => {
  it("提醒卡片的 pet 动作走 type:\"action\"（进账本），不是 type:\"state\"", () => {
    const src = read();
    const line = src.split("\n").find((l) => l.includes('id: c.pet')) || "";
    assert.match(line, /type: "action"/, `卡片动作那行必须是 action：${line.trim()}`);
    assert.doesNotMatch(line, /type: "state"/, "退回裸 state 就会绕过 Intent 账本");
  });

  it("天气反应走 type:\"intent\"（weather/react_weather），不自己 setState", () => {
    const src = read();
    assert.match(src, /type: "intent", intent: \{ source: "weather", kind: "react_weather" \}/);
  });

  it("完成 greet 是唯一允许的裸 state：它是卡片动作的伴随表现，不叠加第二条 ActionResult", () => {
    const src = read();
    const states = src.split("\n").filter((l) => /type: "state"/.test(l));
    assert.equal(states.length, 1, `裸 state 只该剩完成 greet 一处，实际 ${states.length} 处`);
    assert.match(states[0], /state: "greet"/);
    assert.match(src, /不是宠物动作/, "注释要说明为什么这处可以例外");
  });
});
