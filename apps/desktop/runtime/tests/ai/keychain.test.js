"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMacKeychain } = require("../../src/ai/keychain.js");

test("macOS 钥匙串 CLI 兜底：只经 security 参数数组调用，不拼 shell", { skip: process.platform !== "darwin" }, () => {
  const calls = [];
  const exec = (bin, args) => {
    calls.push({ bin, args });
    if (args[0] === "find-generic-password") return "sk-from-keychain\n";
    if (args[0] === "list-keychains") return '"login.keychain-db"\n';
    return "";
  };
  const kc = createMacKeychain({ platform: "darwin", exec });
  assert.equal(kc.available(), true);
  assert.equal(kc.get("deepseek"), "sk-from-keychain");
  kc.set("deepseek", "sk-new-value");
  kc.clear("deepseek");
  for (const call of calls) assert.equal(call.bin, "/usr/bin/security");
  const add = calls.find((c) => c.args[0] === "add-generic-password");
  assert.ok(add);
  assert.ok(add.args.includes("-U"));
  assert.ok(add.args.includes("-a"));
  assert.ok(add.args.includes("deepseek"));
  assert.ok(add.args.includes("sk-new-value"));
});

test("非 macOS 不启用 CLI 兜底", () => {
  const kc = createMacKeychain({ platform: "win32", exec: () => { throw new Error("should not run"); } });
  assert.equal(kc.available(), false);
  assert.equal(kc.get("deepseek"), "");
});
