// ai/credentials.js — 模型 API Key 的宿主侧存储。
// 优先级：Electron safeStorage（加密文件）→ macOS 登录钥匙串 CLI（未签名开发版兜底）→
// 仅本次进程内存。任何情况下都不写明文文件；渲染器/插件只能写新 Key、读「已保存 + 末四位」。
"use strict";
const fs = require("fs");
const path = require("path");

const VERSION = 1;

function cleanKey(value) {
  return typeof value === "string" ? value.trim().slice(0, 8192) : "";
}

function hintOf(key) {
  const k = String(key || "");
  if (!k) return "";
  return k.length <= 4 ? "••••" : `••••${k.slice(-4)}`;
}

function createCredentialStore({ file, safeStorage, keychain, log = () => {} } = {}) {
  const memory = new Map();
  // 本进程内已经探测过（没找到或没解密成功）的 provider，避免每次刷新模型状态都
  // 重新问一次系统钥匙串——未签名开发版上每次访问都可能弹 macOS 授权窗口。
  const checked = new Set();
  const encrypted = loadEntries();
  // 可用性在一次进程生命周期里是稳定的。只探测一次并缓存，否则 isEncryptionAvailable /
  // security list-keychains 会在面板刷新、状态轮询里被反复调用，触发重复授权弹窗。
  let safeProbe = null;
  let keychainProbe = null;

  function safeAvailable() {
    if (safeProbe !== null) return safeProbe;
    try {
      safeProbe = !!(safeStorage
        && typeof safeStorage.isEncryptionAvailable === "function"
        && typeof safeStorage.encryptString === "function"
        && typeof safeStorage.decryptString === "function"
        && safeStorage.isEncryptionAvailable());
    } catch { safeProbe = false; }
    return safeProbe;
  }

  function keychainAvailable() {
    if (keychainProbe !== null) return keychainProbe;
    try {
      keychainProbe = !!(keychain && typeof keychain.available === "function" && keychain.available());
    } catch { keychainProbe = false; }
    return keychainProbe;
  }

  function loadEntries() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!raw || raw.version !== VERSION || !raw.entries || typeof raw.entries !== "object") return {};
      const out = {};
      for (const [id, entry] of Object.entries(raw.entries)) {
        if (typeof id === "string" && entry && typeof entry.enc === "string" && entry.enc) out[id] = { enc: entry.enc };
      }
      return out;
    } catch { return {}; }
  }

  function persist() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, entries: encrypted }, null, 2), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, file);
      try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
    } catch (e) { log(`[ai] 凭据落盘失败：${e.message}`); }
  }

  function decrypt(entry) {
    if (!entry || typeof entry.enc !== "string") return "";
    if (!safeAvailable()) return "";
    try {
      return safeStorage.decryptString(Buffer.from(entry.enc, "base64"));
    } catch (e) {
      log(`[ai] 凭据解密失败：${e.message}`);
      return "";
    }
  }

  function keychainGet(id) {
    if (!keychainAvailable()) return "";
    try { return cleanKey(keychain.get(id)); }
    catch (e) { log(`[ai] 钥匙串读取失败：${e.message}`); return ""; }
  }

  function get(providerId) {
    const id = String(providerId || "");
    if (!id) return "";
    if (memory.has(id)) return memory.get(id);
    if (checked.has(id)) return "";
    let key = decrypt(encrypted[id]);
    if (!key) key = keychainGet(id);
    if (key) {
      memory.set(id, key);
    } else {
      // 记住「这个 provider 本次进程内没有可用 Key」，别让状态刷新反复触发系统弹窗。
      checked.add(id);
    }
    return key;
  }

  function set(providerId, value) {
    const id = String(providerId || "");
    const key = cleanKey(value);
    if (!id) return { ok: false, code: "E_ARGS", error: "缺少模型服务" };
    if (!key) return { ok: false, code: "E_ARGS", error: "API Key 不能为空" };
    checked.delete(id);
    if (safeAvailable()) {
      try {
        const enc = safeStorage.encryptString(key).toString("base64");
        encrypted[id] = { enc };
        persist();
        memory.set(id, key);
        // 避免旧钥匙串条目在 safeStorage 失效后复活。
        if (keychainAvailable()) {
          try { keychain.clear(id); } catch { /* 兜底清理失败不影响主路径 */ }
        }
        return { ok: true, persistent: true, hasKey: true, hint: hintOf(key) };
      } catch (e) {
        log(`[ai] safeStorage 加密失败：${e.message}`);
      }
    }
    if (keychain && typeof keychain.set === "function") {
      try {
        keychain.set(id, key);
        memory.set(id, key);
        if (encrypted[id]) { delete encrypted[id]; persist(); }
        return { ok: true, persistent: true, hasKey: true, hint: hintOf(key) };
      } catch (e) {
        log(`[ai] 钥匙串写入失败：${e.message}`);
      }
    }
    // 没有钥匙串（或写入失败）：只在本次进程内存保存；不写明文文件。
    memory.set(id, key);
    if (encrypted[id]) { delete encrypted[id]; persist(); }
    return { ok: true, persistent: false, hasKey: true, hint: hintOf(key) };
  }

  function clear(providerId) {
    const id = String(providerId || "");
    memory.delete(id);
    // 明确清掉后本进程不必再去钥匙串找一遍；之后重新 set 会解除这个标记。
    checked.add(id);
    if (encrypted[id]) { delete encrypted[id]; persist(); }
    if (keychain && typeof keychain.clear === "function") {
      try { keychain.clear(id); } catch (e) { log(`[ai] 钥匙串清理失败：${e.message}`); }
    }
    return { ok: true, hasKey: false };
  }

  function status(providerId) {
    const key = get(providerId);
    return { hasKey: !!key, hint: hintOf(key), persistent: safeAvailable() || keychainAvailable() };
  }

  function list() {
    const ids = new Set([...Object.keys(encrypted), ...memory.keys()]);
    return [...ids].map((id) => ({ provider: id, hasKey: !!get(id) }));
  }

  return { get, set, clear, status, list, persistent: () => safeAvailable() || keychainAvailable(), file: file || "" };
}

module.exports = { createCredentialStore, hintOf };
