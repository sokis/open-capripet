// ai/keychain.js — macOS 登录钥匙串的 CLI 兜底（Electron safeStorage 不可用时）。
// 未签名/临时签名的开发版里 safeStorage 可能拒绝加密；但仍可以把 API Key 放进
// 登录钥匙串，避免每次重启都要重填。只用参数数组调用 /usr/bin/security，不经过 shell。
// 说明：-w 会让 Key 短暂出现在进程参数里（本机同用户可见），这是 security CLI 的限制；
// 这是「没签名开发版」的兜底，正式签名版仍优先走 safeStorage。
"use strict";
const fs = require("fs");
const { execFileSync } = require("child_process");

const SECURITY = "/usr/bin/security";
const KEYCHAIN_SERVICE = "小羯桌宠.ai-key";

function createMacKeychain({
  service = KEYCHAIN_SERVICE,
  exec = execFileSync,
  platform = process.platform,
} = {}) {
  function available() {
    if (platform !== "darwin") return false;
    if (!fs.existsSync(SECURITY)) return false;
    try {
      exec(SECURITY, ["list-keychains"], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000,
      });
      return true;
    } catch { return false; }
  }

  function get(providerId) {
    if (platform !== "darwin") return "";
    try {
      const out = exec(SECURITY, [
        "find-generic-password", "-a", String(providerId), "-s", service, "-w",
      ], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 });
      return String(out || "").trim();
    } catch { return ""; }
  }

  function set(providerId, key) {
    exec(SECURITY, [
      "add-generic-password", "-U", "-a", String(providerId), "-s", service, "-w", String(key),
    ], { encoding: "utf8", stdio: ["ignore", "ignore", "ignore"], timeout: 3000 });
  }

  function clear(providerId) {
    try {
      exec(SECURITY, [
        "delete-generic-password", "-a", String(providerId), "-s", service,
      ], { encoding: "utf8", stdio: ["ignore", "ignore", "ignore"], timeout: 3000 });
    } catch { /* 不存在的条目无所谓 */ }
  }

  return { available, get, set, clear, service };
}

module.exports = { createMacKeychain, KEYCHAIN_SERVICE };
