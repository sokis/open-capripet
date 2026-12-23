// pack/constants.js — 包宿主的共享常量与 pet-core 懒加载。
"use strict";
const { protocol } = require("electron");

const PROTOCOL = "petpack";
const DEFAULT_PACK = "capricorn";
const HOTSWAP_TIMEOUT_MS = 2500;
const READY_TIMEOUT_MS = 5000;
const FAILED_TARGET_COOLDOWN_MS = 30000;

const coreRef = { value: null };
let coreErr = null;
function ensureCore() {
  if (coreRef.value) return coreRef.value;
  try {
    coreRef.value = require("../../dist/vendor/pet-core.cjs");
  } catch (error) {
    coreErr = error;
  }
  if (!coreRef.value) {
    throw new Error(`pet-core vendor 不可用：${coreErr ? coreErr.message : "unknown"}；请先运行 pnpm core:vendor`);
  }
  return coreRef.value;
}

function headers(type) {
  return {
    "content-type": type,
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
  };
}

module.exports = {
  protocol, PROTOCOL, DEFAULT_PACK, HOTSWAP_TIMEOUT_MS, READY_TIMEOUT_MS,
  FAILED_TARGET_COOLDOWN_MS, ensureCore, coreRef, headers,
};
