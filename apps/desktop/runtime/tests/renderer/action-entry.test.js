"use strict";
// 统一动作入口的结构守门。
//
// 这里只证明「结构上没有第二条播放/上报入口」，不证明行为正确（行为归 --gate-loop）。
// 价值在于：把最容易被后人顺手加回来的旁路钉死——新增实现请改这里并说明为什么它不再是旁路，
// 不要靠改断言放行。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RENDERER = path.join(__dirname, "../../src/renderer");

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "vendor") continue;
      out.push(...walk(full));
    } else if (entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

const FILES = walk(RENDERER);
const rel = (file) => path.relative(RENDERER, file).replaceAll(path.sep, "/");
const sources = new Map(FILES.map((file) => [file, fs.readFileSync(file, "utf8")]));

function filesMatching(re) {
  return FILES.filter((file) => re.test(sources.get(file))).map(rel).sort();
}

describe("统一动作入口的结构不变量", () => {
  it("playAction 只有 intent.js 一个调用点", () => {
    // actions.js 是唯一实现；任何第二个调用点都意味着有人绕开 act 直接播目录动作。
    assert.deepEqual(filesMatching(/\bplayAction\s*\(/), [
      "runtime/actions.js",
      "runtime/intent.js",
    ]);
    const intent = sources.get(path.join(RENDERER, "runtime/intent.js"));
    assert.match(intent, /playAction\(picked\.action\.id/);
  });

  it("ActionResult 只从 intent.js（发生）与 action-report.js（终态/微反应）上报宿主", () => {
    // 两个出口都进同一份 INTENT_LOG：intent.js 记「提交」并 +1 INTENT_COUNT；
    // action-report.js 记终态/本地微反应但不涨提交数（见 terminal-status.test.js）。
    assert.deepEqual(filesMatching(/reportActionResult/), ["runtime/action-report.js", "runtime/intent.js"]);
  });

  it("渲染器不得调用旧的 assistant:interaction 旁路", () => {
    // 该通道能直接写宿主情绪、绕过 ActionResult；本轮已从 preload/IPC 契约删除，
    // 这里防止渲染器再把它接回来。注意别和 drives.js 的本地交互成本 noteInteraction 混淆。
    assert.deepEqual(filesMatching(/petAPI\s*\.\s*noteInteraction|["']assistant:interaction["']/), []);
  });

  it("playingActionId 只有播放器写、状态机/生命周期清", () => {
    // lifecycle 在「播完一轮」后清 playingActionId：姿态保留，但账本上已终态，
    // 否则下一次正常切状态会被误记成 interrupted。
    const writers = filesMatching(/state\.playingActionId\s*=/);
    assert.deepEqual(writers, ["runtime/action-lifecycle.js", "runtime/actions.js", "runtime/machine.js", "runtime/state.js"]);
  });
});
