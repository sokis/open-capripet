"use strict";
// S4 结构守门：动作终态与本地微反应真的有生产者，且不会偷偷涨「Intent 提交数」。
//
// 这里证「有生产点、走的是同一条账本」，不证行为时序（行为归 --gate-loop）。
// 价值：任何人把 completed/interrupted/cancelled 删回「只有 acted」，或让终态重复计提交，测试红。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RUNTIME = path.join(__dirname, "../../src/renderer/runtime");
const read = (f) => fs.readFileSync(path.join(RUNTIME, f), "utf8");

describe("动作终态：生产者", () => {
  it("completed 有两个真实生产点：一轮片长 + loop 动作自动收尾", () => {
    const life = read("action-lifecycle.js");
    assert.match(life, /endActive\("completed", "elapsed"\)/, "缺少「播完一轮」completed");
    const actions = read("actions.js");
    assert.match(actions, /endActive\("completed", "auto-return"\)/, "loop 动作自动收尾没有 completed");
  });

  it("interrupted 由状态切换抢占产生；cancelled 由用户主动打断产生", () => {
    const machine = read("machine.js");
    assert.match(machine, /interruptActive\("state-change"\)/);
    const ui = read("ui.js");
    assert.match(ui, /cancelActive\("drag"\)/, "拖拽开始没有记 cancelled");
    const life = read("action-lifecycle.js");
    assert.match(life, /export function interruptActive/);
    assert.match(life, /export function cancelActive/);
    // 三个终态都能被 ActionResult 的 allowed 集合合法承载
    // 真源已抽到 packages/pet-intent-model，运行时读 vendor 产物（字符串常量仍在）
    const model = fs.readFileSync(path.join(__dirname, "../../dist/vendor/renderer/pet-intent-model.js"), "utf8");
    for (const s of ["completed", "interrupted", "cancelled"]) assert.ok(model.includes(`"${s}"`), s);
  });

  it("终态不走「提交」计数：reportTerminal 不碰 INTENT_COUNT", () => {
    const report = read("action-report.js");
    assert.doesNotMatch(report, /state\.INTENT_COUNT\s*=/, "终态记账不能增加提交数（门禁 exactly-once 依赖它）");
    assert.match(report, /reportActionResult/, "终态没有回报宿主");
    const life = read("action-lifecycle.js");
    assert.match(life, /noteLocal\(/, "缺少本地微反应记账入口");
  });

  it("本地微反应四个入口都记账", () => {
    const ui = read("ui.js");
    assert.match(ui, /noteLocal\("wheel"/, "滚轮没记本地微反应");
    assert.match(ui, /noteLocal\("press"/, "长按没记本地微反应");
    const pointer = read("pointer.js");
    assert.match(pointer, /noteLocal\("peek"/, "烦躁张望没记本地微反应");
    assert.match(pointer, /noteLocal\("arrive"/, "到站探头没记本地微反应");
  });
});

describe("动作终态：宿主账本", () => {
  const feedback = fs.readFileSync(path.join(__dirname, "../../src/assistant/action-feedback.js"), "utf8");

  it("按 scope 分账：动作 / 卡片 / 微反应各算各的", () => {
    assert.match(feedback, /service\.cardCount/, "没有卡片账");
    assert.match(feedback, /service\.microCount/, "没有微反应账");
    assert.match(feedback, /scope === 'card'/);
    assert.match(feedback, /scope === 'local'/);
  });

  it("同一 intentId 的 acted 只记一次，终态可补记但不二次应用效果", () => {
    assert.match(feedback, /if \(seen && status === 'acted'\) return false;/);
    assert.match(feedback, /if \(!seen && \(status === 'acted' \|\| status === 'completed'\) && entry\.effect\)/);
  });

  it("卡片动作在 AssistantService 记 scope=card 的 ActionResult（单一来源）", () => {
    // 记账点必须在 service 里：IPC 层的写法会漏掉宿主内部/门禁直接调 act() 的路径，
    // 而且和 service 同时写会双记。IPC 层现在只留一句「别在这里再记一遍」。
    // 记账在 card-ledger.js，调用点在 card-actions.js（都是从 index.js 拆出来的方法组）
    const ledger = fs.readFileSync(path.join(__dirname, "../../src/assistant/card-ledger.js"), "utf8");
    const actions = fs.readFileSync(path.join(__dirname, "../../src/assistant/card-actions.js"), "utf8");
    assert.match(ledger, /scope: 'card'/);
    assert.match(ledger, /intentId: `card-\$\{id\}-\$\{action\}`/);
    assert.match(ledger, /action === 'undo'/, "undo 是回退，不该记成卡片动作");
    assert.match(actions, /noteCardAction\(this, id, action\)/, "act() 必须调用账本");
    const ipc = fs.readFileSync(path.join(__dirname, "../../src/ipc/index.js"), "utf8");
    assert.doesNotMatch(ipc, /scope: "card"/, "IPC 层不许再记一遍（会双计）");
  });
});
