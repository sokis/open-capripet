// pack-load/identity.js — 用户称呼覆盖：清洗、读取与套用到运行时配置。
// 包只提供默认值（persona.name / persona.address）；用户覆盖存 pet-state.json.identity。
"use strict";

const MAX_IDENTITY_CHARS = 20;

/** 清洗用户输入。空字符串表示“清除覆盖，回到包默认”。 */
function normalizeIdentityValue(value) {
  if (typeof value !== "string") return { ok: false, error: "bad-identity" };
  const text = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return { ok: true, value: "" };
  // 占位符替换在气泡里做；花括号会让 {name}/{address} 互相嵌套。
  if (/[{}]/.test(text)) return { ok: false, error: "bad-identity-char" };
  const chars = Array.from(text);
  if (chars.length > MAX_IDENTITY_CHARS) return { ok: false, error: "identity-too-long" };
  return { ok: true, value: text };
}

/** 从 pet-state.json 读出可用覆盖；坏值静默回退，不阻断启动。 */
function readIdentity(state) {
  const raw = state && typeof state === "object" && state.identity && typeof state.identity === "object"
    ? state.identity
    : {};
  const petName = normalizeIdentityValue(raw.petName);
  const address = normalizeIdentityValue(raw.address);
  return {
    petName: petName.ok ? petName.value : "",
    address: address.ok ? address.value : "",
  };
}

/**
 * 套用覆盖。必须在每次 buildRuntimeConfig 之后调用——包括 install 与 env tick，
 * 否则情境每秒重建配置时会把用户称呼冲掉。
 */
function applyIdentity(config, identity, persona) {
  if (!config) return config;
  const p = persona && typeof persona === "object" ? persona : {};
  const id = identity && typeof identity === "object" ? identity : {};
  config.petName = id.petName || p.name || config.petName || "";
  // 没有用户称呼、包也没写 address 时留空；气泡统一回退成「你」。
  config.petAddress = id.address || p.address || "";
  return config;
}

module.exports = { MAX_IDENTITY_CHARS, normalizeIdentityValue, readIdentity, applyIdentity };
