"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createActions } = require("../../src/agent/actions.js");
const permissions = require("../../src/agent/permissions.js");

function setup(grant = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-actions-"));
  const file = path.join(dir, "permissions.json");
  if (grant) permissions.save(file, { "agent.pet.write": true });
  const calls = [];
  const events = [];
  const drive = {
    query: () => ({ pos: { x: 10, y: 20 }, state: "idle" }),
    command: (cmd) => { calls.push(cmd); return { ok: true }; },
  };
  const actions = createActions({
    getDrive: () => drive,
    permissionsFile: file,
    say: (text, opts) => calls.push({ say: text, ...opts }),
    interact: (kind) => calls.push({ interact: kind }),
    emit: (domain, type, payload) => events.push({ domain, type, payload }),
  });
  return { dir, actions, calls, events };
}

test("未授权时拒绝并记 denied 审计", () => {
  const { dir, actions, calls, events } = setup(false);
  try {
    const res = actions.run("pet.move", { x: 1, y: 2 });
    assert.equal(res.ok, false);
    assert.equal(res.code, "E_PERMISSION_DENIED");
    assert.equal(calls.length, 0);
    assert.equal(events[0].type, "agent.tool");
    assert.equal(events[0].payload.confirm, "denied");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("授权后按工具映射到 drive，并记 granted 审计", () => {
  const { dir, actions, calls, events } = setup(true);
  try {
    assert.deepEqual(actions.run("pet.move", { x: 100, y: 200 }), { ok: true });
    assert.deepEqual(calls.at(-1), { type: "move", x: 100, y: 200 });

    actions.run("pet.follow", { target: "cursor", distance: 50 });
    assert.equal(calls.at(-1).type, "follow");

    actions.run("pet.follow", { on: false });
    assert.equal(calls.at(-1).on, false);

    actions.run("pet.wander", { intensity: 0.5 });
    assert.equal(calls.at(-1).type, "wander");

    actions.run("pet.pose", { state: "idle" });
    assert.equal(calls.at(-1).type, "pose");

    actions.run("pet.interact", { type: "click" });
    assert.deepEqual(calls.at(-1), { interact: "click" });

    actions.run("pet.say", { text: "  你好  ", tone: "warn" });
    assert.deepEqual(calls.at(-1), { say: "你好", tone: "warn", panel: false });

    assert.equal(events.at(-1).payload.confirm, "granted");
    assert.equal(events.at(-1).payload.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("参数非法返回 E_ARGS，不调用 drive", () => {
  const { dir, actions, calls } = setup(true);
  try {
    assert.equal(actions.run("pet.move", { x: "a", y: 2 }).code, "E_ARGS");
    assert.equal(actions.run("pet.follow", { target: "peer" }).code, "E_ARGS");
    assert.equal(actions.run("pet.wander", { intensity: 2 }).code, "E_ARGS");
    assert.equal(actions.run("pet.pose", {}).code, "E_ARGS");
    assert.equal(actions.run("pet.say", { text: "" }).code, "E_ARGS");
    assert.equal(calls.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pet.query 不需要授权", () => {
  const { dir, actions } = setup(false);
  try {
    const res = actions.run("pet.query", {});
    assert.equal(res.ok, true);
    assert.equal(res.data.pos.x, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("未知工具返回 E_TOOL_UNKNOWN", () => {
  const { dir, actions } = setup(true);
  try {
    assert.equal(actions.run("pet.fly", {}).code, "E_TOOL_UNKNOWN");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
