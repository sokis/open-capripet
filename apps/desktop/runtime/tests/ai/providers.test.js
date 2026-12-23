"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  listProviders, classifyBaseUrl, validateProviderConfig, hasConsent,
} = require("../../src/ai/providers.js");

test("首批 provider 包含 DeepSeek/Kimi/MiniMax/OpenAI 与自定义、本机", () => {
  const ids = listProviders().map((p) => p.id);
  for (const id of ["deepseek", "moonshotai-cn", "moonshotai", "minimax-cn", "minimax", "openai", "custom", "ollama"]) {
    assert.ok(ids.includes(id), id);
  }
  const custom = listProviders().find((p) => p.id === "custom");
  assert.ok(custom.presets.some((x) => x.baseUrl.includes("dashscope")));
  assert.ok(custom.presets.some((x) => x.baseUrl.includes("bigmodel")));
});

test("classifyBaseUrl：loopback 可 http，远程必须 https，禁止凭据/查询串", () => {
  const local = classifyBaseUrl("http://127.0.0.1:11434/");
  assert.equal(local.ok, true);
  assert.equal(local.local, true);
  assert.equal(local.baseUrl, "http://127.0.0.1:11434");
  const remote = classifyBaseUrl("https://api.deepseek.com/v1/");
  assert.equal(remote.ok, true);
  assert.equal(remote.local, false);
  assert.equal(remote.baseUrl, "https://api.deepseek.com/v1");
  assert.equal(classifyBaseUrl("http://api.deepseek.com/v1").ok, false);
  assert.equal(classifyBaseUrl("https://user:pass@api.example.com").ok, false);
  assert.equal(classifyBaseUrl("https://api.example.com/v1?key=x").ok, false);
  assert.equal(classifyBaseUrl("ftp://127.0.0.1").ok, false);
});

test("validateProviderConfig：Ollama 只允许本机；云端清空 baseUrl", () => {
  assert.equal(validateProviderConfig("ollama", "http://localhost:11434").ok, true);
  const bad = validateProviderConfig("ollama", "http://10.0.0.5:11434");
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "E_AI_ENDPOINT");
  const cloud = validateProviderConfig("deepseek", "https://evil.example.com");
  assert.equal(cloud.ok, true);
  assert.equal(cloud.baseUrl, "");
  assert.equal(cloud.requiresConsent, true);
  assert.equal(cloud.consentKey, "deepseek");
});

test("validateProviderConfig：custom 本机无需同意，远程按 host 同意", () => {
  const local = validateProviderConfig("custom", "http://127.0.0.1:1234/v1/");
  assert.equal(local.ok, true);
  assert.equal(local.requiresConsent, false);
  assert.equal(local.consentKey, null);
  const remote = validateProviderConfig("custom", "https://api.siliconflow.cn/v1");
  assert.equal(remote.ok, true);
  assert.equal(remote.requiresConsent, true);
  assert.equal(remote.consentKey, "custom@api.siliconflow.cn");
});

test("hasConsent：未同意拒绝；同意后按 provider/host 生效", () => {
  const cfg = { cloudConsent: { deepseek: "2026-12-17T08:00:00.000Z", "custom@api.example.com": "2026-12-17T08:00:00.000Z" } };
  assert.equal(hasConsent(cfg, "deepseek", ""), true);
  assert.equal(hasConsent({ cloudConsent: {} }, "deepseek", ""), false);
  assert.equal(hasConsent(cfg, "custom", "https://api.example.com/v1"), true);
  assert.equal(hasConsent(cfg, "custom", "https://other.example.com/v1"), false);
  assert.equal(hasConsent(cfg, "ollama", "http://127.0.0.1:11434"), true);
});
