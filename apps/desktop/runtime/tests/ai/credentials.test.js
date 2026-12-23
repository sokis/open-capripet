"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createCredentialStore, hintOf } = require("../../src/ai/credentials.js");

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`enc:${Buffer.from(String(s), "utf8").toString("base64")}`, "utf8"),
    decryptString: (buf) => {
      const text = String(buf).replace(/^enc:/, "");
      return Buffer.from(text, "base64").toString("utf8");
    },
  };
}

test("hintOf 只露末四位", () => {
  assert.equal(hintOf("sk-12345678"), "••••5678");
  assert.equal(hintOf("abc"), "••••");
  assert.equal(hintOf(""), "");
});

test("safeStorage 可用：加密落盘、重启可读、文件不含明文、可清除", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-cred-"));
  const file = path.join(dir, "credentials.json");
  const secret = "sk-super-secret-1234";
  const store = createCredentialStore({ file, safeStorage: fakeSafeStorage() });
  const r = store.set("deepseek", secret);
  assert.equal(r.ok, true);
  assert.equal(r.persistent, true);
  assert.equal(store.get("deepseek"), secret);
  assert.deepEqual(store.status("deepseek"), { hasKey: true, hint: "••••1234", persistent: true });
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(!raw.includes(secret), "文件不应包含明文 Key");
  const again = createCredentialStore({ file, safeStorage: fakeSafeStorage() });
  assert.equal(again.get("deepseek"), secret);
  store.clear("deepseek");
  assert.equal(store.get("deepseek"), "");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).entries.deepseek, undefined);
  assert.equal(createCredentialStore({ file, safeStorage: fakeSafeStorage() }).get("deepseek"), "");
});

test("无钥匙串：只在本次进程内存保存，不写明文文件", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-cred-"));
  const file = path.join(dir, "credentials.json");
  const store = createCredentialStore({ file, safeStorage: null });
  const r = store.set("openai", "sk-mem");
  assert.equal(r.ok, true);
  assert.equal(r.persistent, false);
  assert.equal(store.get("openai"), "sk-mem");
  assert.equal(fs.existsSync(file), false);
  const afterRestart = createCredentialStore({ file, safeStorage: null });
  assert.equal(afterRestart.get("openai"), "");
});

test("空 Key 拒绝、未知 provider 由上层拒绝", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-cred-"));
  const store = createCredentialStore({ file: path.join(dir, "credentials.json"), safeStorage: null });
  assert.equal(store.set("openai", "   ").ok, false);
  assert.equal(store.set("", "sk").ok, false);
});

test("safeStorage 不可用：macOS 钥匙串兜底（注入假实现），不落明文文件", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-cred-kc-"));
  const file = path.join(dir, "credentials.json");
  const map = new Map();
  const fakeKeychain = {
    available: () => true,
    get: (id) => map.get(id) || "",
    set: (id, key) => { map.set(id, key); },
    clear: (id) => { map.delete(id); },
  };
  const store = createCredentialStore({ file, safeStorage: null, keychain: fakeKeychain });
  const r = store.set("deepseek", "sk-in-keychain-9876");
  assert.equal(r.ok, true);
  assert.equal(r.persistent, true);
  assert.equal(map.get("deepseek"), "sk-in-keychain-9876");
  assert.equal(fs.existsSync(file), false);
  const again = createCredentialStore({ file, safeStorage: null, keychain: fakeKeychain });
  assert.equal(again.get("deepseek"), "sk-in-keychain-9876");
  again.clear("deepseek");
  assert.equal(map.has("deepseek"), false);
  assert.equal(createCredentialStore({ file, safeStorage: null, keychain: fakeKeychain }).get("deepseek"), "");
});

test("凭据可用性只探测一次，状态刷新不再反复触发钥匙串授权", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-cred-probe-"));
  const file = path.join(dir, "credentials.json");
  let safeCalls = 0;
  let keychainCalls = 0;
  const safe = fakeSafeStorage();
  safe.isEncryptionAvailable = () => { safeCalls += 1; return true; };
  const keychain = {
    available: () => { keychainCalls += 1; return true; },
    get: () => "", set: () => {}, clear: () => {},
  };
  const store = createCredentialStore({ file, safeStorage: safe, keychain });
  for (let i = 0; i < 5; i++) {
    store.status("deepseek");
    store.persistent();
    store.get("deepseek");
  }
  assert.equal(safeCalls, 1, "safeStorage.isEncryptionAvailable 只能探测一次");
  assert.equal(keychainCalls, 1, "钥匙串可用性只能探测一次");
});

test("没找到的 Key 在本次进程内记住，不反复调用钥匙串；重新保存后可正常读取", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-cred-miss-"));
  const file = path.join(dir, "credentials.json");
  const map = new Map();
  let gets = 0;
  const keychain = {
    available: () => true,
    get: (id) => { gets += 1; return map.get(id) || ""; },
    set: (id, key) => { map.set(id, key); },
    clear: (id) => { map.delete(id); },
  };
  const store = createCredentialStore({ file, safeStorage: null, keychain });
  assert.equal(store.get("deepseek"), "");
  assert.equal(store.get("deepseek"), "");
  assert.equal(store.get("deepseek"), "");
  assert.equal(gets, 1, "同一次进程里缺 Key 不应反复查钥匙串");

  store.set("deepseek", "sk-new-key");
  assert.equal(store.get("deepseek"), "sk-new-key");
  assert.equal(gets, 1, "保存后的 Key 来自内存，无需再查");
});
