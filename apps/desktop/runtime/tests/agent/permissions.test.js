"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const permissions = require("../../src/agent/permissions.js");

test("默认全拒绝，坏 JSON 也不抛", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-perm-"));
  try {
    const file = path.join(dir, "permissions.json");
    assert.equal(permissions.allowed(permissions.load(file), "agent.pet.write"), false);
    fs.writeFileSync(file, "{ 不是 json", "utf8");
    const cfg = permissions.load(file);
    assert.equal(permissions.allowed(cfg, "agent.pet.write"), false);
    assert.equal(Object.keys(cfg.scopes).length, permissions.SCOPES.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("只认严格 true，未知 scope 与版本不符回落默认", () => {
  const yes = permissions.normalize({
    version: 1,
    scopes: { "agent.pet.write": true, "agent.pack.write": "true", "agent.unknown": true },
  });
  assert.equal(permissions.allowed(yes, "agent.pet.write"), true);
  assert.equal(permissions.allowed(yes, "agent.pack.write"), false);
  assert.equal(yes.scopes["agent.unknown"], undefined);

  const wrongVersion = permissions.normalize({ version: 2, scopes: { "agent.pet.write": true } });
  assert.equal(permissions.allowed(wrongVersion, "agent.pet.write"), false);
});

test("save/load 往返，updatedAt 写入", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-perm-"));
  try {
    const file = path.join(dir, "nested", "permissions.json");
    permissions.save(file, { "agent.pet.write": true });
    const cfg = permissions.load(file);
    assert.equal(permissions.allowed(cfg, "agent.pet.write"), true);
    assert.ok(typeof cfg.updatedAt === "string" && cfg.updatedAt.length > 0);
    assert.equal(fs.existsSync(`${file}.tmp`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
