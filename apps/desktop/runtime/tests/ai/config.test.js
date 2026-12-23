"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadAiConfig, normalizeConfig, isLocalUrl, DEFAULTS } = require("../../src/ai/config.js");

function tmpFile(raw) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-cfg-"));
  const file = path.join(dir, "ai.json");
  if (raw !== undefined) fs.writeFileSync(file, raw, "utf8");
  return file;
}

test("缺失/坏文件回落默认值", () => {
  assert.deepEqual(loadAiConfig(tmpFile()), DEFAULTS);
  assert.deepEqual(loadAiConfig(tmpFile("{bad json")), DEFAULTS);
  assert.deepEqual(loadAiConfig(tmpFile("[]")), DEFAULTS);
});

test("v1 → v2：ollamaBaseUrl 迁移成 provider/baseUrl，字段收敛", () => {
  const file = tmpFile(JSON.stringify({
    ollamaBaseUrl: "http://127.0.0.1:9999/", model: " m1 ", timeoutMs: 5, agentEndpoint: 3,
  }));
  const cfg = loadAiConfig(file);
  assert.equal(cfg.version, 2);
  assert.equal(cfg.provider, "ollama");
  assert.equal(cfg.baseUrl, "http://127.0.0.1:9999/");
  assert.equal(cfg.model, "m1");
  assert.equal(cfg.timeoutMs, 60000);
  assert.equal(cfg.agentEndpoint, "");
});

test("云端 provider 只保留目录内地址，不采信文件里的 baseUrl", () => {
  const cfg = normalizeConfig({
    provider: "deepseek", model: "deepseek-chat", baseUrl: "http://10.0.0.5:11434",
    thinkingLevel: "medium", timeoutMs: 120000,
    cloudConsent: { deepseek: "2026-12-17T08:00:00.000Z" },
  });
  assert.equal(cfg.provider, "deepseek");
  assert.equal(cfg.baseUrl, "");
  assert.equal(cfg.thinkingLevel, "medium");
  assert.equal(cfg.timeoutMs, 120000);
  assert.equal(cfg.cloudConsent.deepseek, "2026-12-17T08:00:00.000Z");
});

test("未知 provider 回落 ollama，绝不静默切到云端", () => {
  const cfg = normalizeConfig({ provider: "some-cloud", model: "x", baseUrl: "https://api.example.com" });
  assert.equal(cfg.provider, "ollama");
  assert.equal(cfg.cloudConsent.deepseek, undefined);
});

test("custom 保留用户地址；features 与同意项收敛", () => {
  const cfg = normalizeConfig({
    provider: "custom", baseUrl: "https://api.example.com/v1", model: "m",
    thinkingLevel: "nonsense", features: { tools: false, images: true },
    cloudConsent: { "custom@api.example.com": "2026-12-17T08:00:00.000Z", bad: 1 },
  });
  assert.equal(cfg.provider, "custom");
  assert.equal(cfg.baseUrl, "https://api.example.com/v1");
  assert.equal(cfg.thinkingLevel, "off");
  assert.deepEqual(cfg.features, { tools: false, images: true });
  assert.equal(cfg.cloudConsent["custom@api.example.com"], "2026-12-17T08:00:00.000Z");
  assert.equal(cfg.cloudConsent.bad, undefined);
});

test("isLocalUrl 只认本机 http", () => {
  assert.equal(isLocalUrl("http://127.0.0.1:11434"), true);
  assert.equal(isLocalUrl("http://localhost:11434"), true);
  assert.equal(isLocalUrl("http://[::1]:11434"), true);
  assert.equal(isLocalUrl("https://127.0.0.1"), false);
  assert.equal(isLocalUrl("http://10.0.0.5:11434"), false);
  assert.equal(isLocalUrl("not a url"), false);
});
