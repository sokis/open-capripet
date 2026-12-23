"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { resolveModel } = require("../../src/ai/model.js");

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

test("Ollama 配置了 model 时直接用，不请求 tags", async () => {
  const out = await resolveModel({ provider: "ollama", baseUrl: "http://127.0.0.1:11434", model: "my-model" });
  assert.equal(out.provider, "ollama");
  assert.equal(out.modelId, "my-model");
  assert.equal(out.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(out.cloud, false);
});

test("Ollama model 为空时取 /api/tags 第一个", async () => {
  const { server, url } = await serve((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ models: [{ name: "gemma4:e4b" }, { name: "other" }] }));
  });
  try {
    const out = await resolveModel({ provider: "ollama", baseUrl: url, model: "" });
    assert.equal(out.modelId, "gemma4:e4b");
    assert.equal(out.baseUrl, `${url}/v1`);
  } finally { server.close(); }
});

test("Ollama tags 为空返回 E_AI_NO_MODEL", async () => {
  const { server, url } = await serve((req, res) => {
    res.end(JSON.stringify({ models: [] }));
  });
  try {
    await assert.rejects(
      () => resolveModel({ provider: "ollama", baseUrl: url, model: "" }),
      (e) => e.code === "E_AI_NO_MODEL",
    );
  } finally { server.close(); }
});

test("Ollama 非本机地址直接拒绝", async () => {
  await assert.rejects(
    () => resolveModel({ provider: "ollama", baseUrl: "http://10.1.2.3:11434", model: "" }),
    (e) => e.code === "E_AI_ENDPOINT",
  );
});

test("云端 provider 未同意：E_AI_CONSENT，不检查 Key、不发请求", async () => {
  await assert.rejects(
    () => resolveModel({ provider: "deepseek", model: "deepseek-chat" }, { apiKey: "" }),
    (e) => e.code === "E_AI_CONSENT",
  );
});

test("云端 provider 同意但无 Key：E_AI_NO_KEY", async () => {
  const cfg = {
    provider: "deepseek", model: "deepseek-chat",
    cloudConsent: { deepseek: "2026-12-17T08:00:00.000Z" },
  };
  await assert.rejects(() => resolveModel(cfg, { apiKey: "" }), (e) => e.code === "E_AI_NO_KEY");
});

test("云端 provider 同意 + Key：解析 provider/model，保留 Key 给运行时", async () => {
  const cfg = {
    provider: "deepseek", model: "deepseek-chat",
    features: { tools: true, images: false }, thinkingLevel: "medium",
    cloudConsent: { deepseek: "2026-12-17T08:00:00.000Z" },
  };
  const out = await resolveModel(cfg, { apiKey: "sk-test" });
  assert.equal(out.provider, "deepseek");
  assert.equal(out.modelId, "deepseek-chat");
  assert.equal(out.baseUrl, "");
  assert.equal(out.apiKey, "sk-test");
  assert.equal(out.cloud, true);
  assert.equal(out.thinkingLevel, "medium");
});

test("cloud provider 不允许空模型自动挑选", async () => {
  const cfg = {
    provider: "openai", model: "",
    cloudConsent: { openai: "2026-12-17T08:00:00.000Z" },
  };
  await assert.rejects(() => resolveModel(cfg, { apiKey: "sk-test" }), (e) => e.code === "E_AI_NO_MODEL");
});

test("custom 本机 http 地址可用；远程 http 必须是 https", async () => {
  const local = await resolveModel({ provider: "custom", baseUrl: "http://127.0.0.1:1234/v1", model: "m" });
  assert.equal(local.baseUrl, "http://127.0.0.1:1234/v1");
  assert.equal(local.cloud, false);
  await assert.rejects(
    () => resolveModel({ provider: "custom", baseUrl: "http://api.example.com/v1", model: "m" }),
    (e) => e.code === "E_AI_ENDPOINT",
  );
});

test("custom 远程地址需要按 host 同意", async () => {
  const base = { provider: "custom", baseUrl: "https://api.siliconflow.cn/v1/", model: "m" };
  await assert.rejects(() => resolveModel(base), (e) => e.code === "E_AI_CONSENT");
  const cfg = {
    ...base,
    cloudConsent: { "custom@api.siliconflow.cn": "2026-12-17T08:00:00.000Z" },
  };
  const out = await resolveModel(cfg, { apiKey: "sk-test" });
  assert.equal(out.provider, "custom");
  assert.equal(out.baseUrl, "https://api.siliconflow.cn/v1");
  assert.equal(out.cloud, true);
  assert.equal(out.apiKey, "sk-test");
});
