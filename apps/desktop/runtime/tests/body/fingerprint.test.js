"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createAiSession } = require("../../src/ai/session.js");
const { createBodySurface } = require("../../src/body/surface.js");

test("capabilityFingerprint 变化会重建会话并刷新 pet_pose 的 DLC 状态枚举", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "body-fingerprint-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    provider: "ollama", baseUrl: "http://127.0.0.1:11434", model: "test-model", timeoutMs: 5000,
  }), "utf8");
  const states = ["idle"];
  const actions = [{ id: "idle-action", label: "待机", states: ["idle"] }];
  const created = [];
  const surface = createBodySurface({ featureOn: () => true, getActions: () => actions });
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {}, bodySurface: surface,
    petControl: { query: () => ({ states: states.slice() }), command: () => ({ ok: true }), on: () => {} },
    createAgent: (opts) => {
      created.push(opts);
      return { agent: {
        state: { messages: opts.messages, tools: opts.tools },
        subscribe: () => () => {}, prompt: async () => {}, abort: () => {},
      } };
    },
  });
  try {
    await session.snapshotForRun("人设");
    await session.snapshotForRun("人设");
    assert.equal(created.length, 1, "内容不变不重建");
    const pose = (opts) => opts.tools.find((tool) => tool.name === "pet_pose").parameters.properties.state.enum;
    assert.deepEqual(pose(created[0]), ["idle"]);
    created[0].messages.push({ role: "user", content: [{ type: "text", text: "保留这句历史" }] });
    states.push("surf");
    actions.push({ id: "surf", label: "踏浪冲浪", states: ["surf"], extension: "poseidon-dlc" });
    await session.snapshotForRun("人设");
    assert.equal(created.length, 2, "DLC 内容指纹变化必须重建");
    assert.deepEqual(pose(created[1]), ["idle", "surf"], "新状态枚举立即刷新");
    assert.equal(created[1].messages.length, 1, "重建保留历史条数");
    assert.equal(created[1].messages[0].role, "user");
    assert.equal(created[1].messages[0].content[0].text, "保留这句历史");
  } finally { session.dispose(); }
});
