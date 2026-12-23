"use strict";
// 聊天首 token 回归：本地 Ollama 的 thinking 模型（如 gemma4:e4b）在 /v1 默认先跑隐藏推理，
// 应用内 thinking=off 时必须显式 reasoning_effort:"none"（并带 think:false 兼容旧版），
// 否则用户要等 3-8 秒才看到第一段可见文本；同时 keep_alive 让本地模型保持热态。
// 只对 provider=ollama 注入，不污染 custom/云端请求体。
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function loadPetAgent() {
  const p = path.join(__dirname, "../../../../../packages/pet-agent/src/index.mjs");
  return import(pathToFileURL(p).href);
}

function startFakeOllama() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* ignore */ }
      seen.push({ url: req.url, body });
      const model = (body && body.model) || "test-model";
      const base = { id: "chatcmpl-test", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
      if (body && body.stream === false) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port })));
}

test("Ollama 请求：thinking 关闭时显式排除隐藏推理并保持 keep_alive", async () => {
  const { petChat } = await loadPetAgent();
  const { server, seen, port } = await startFakeOllama();
  try {
    const r = await petChat({
      provider: "ollama", modelId: "test-model", baseUrl: `http://127.0.0.1:${port}`,
      messages: [{ role: "user", content: "你好" }], features: { tools: false }, maxTokens: 16, timeoutMs: 5000,
    });
    assert.equal(r.text, "OK");
    assert.equal(seen.length, 1);
    const b = seen[0].body;
    assert.match(seen[0].url, /\/chat\/completions$/);
    assert.equal(b.model, "test-model");
    assert.equal(b.reasoning_effort, "none", "Ollama /v1 需要 reasoning_effort=none 才能关掉 gemma4 等模型的默认隐藏推理");
    assert.equal(b.think, false, "同时带原生 think:false，兼容已修该参数的 Ollama 版本");
    assert.equal(b.keep_alive, "30m", "本地模型保持 30 分钟热态，避免闲置后首条消息冷加载");
  } finally { server.close(); }
});

test("custom / 云端 provider 不注入 Ollama 专有字段", async () => {
  const { petChat } = await loadPetAgent();
  const { server, seen, port } = await startFakeOllama();
  try {
    const r = await petChat({
      provider: "custom", modelId: "test-model", baseUrl: `http://127.0.0.1:${port}`, apiKey: "x",
      messages: [{ role: "user", content: "你好" }], features: { tools: false }, maxTokens: 16, timeoutMs: 5000,
    });
    assert.equal(r.text, "OK");
    const b = seen[0].body;
    assert.equal(b.reasoning_effort, undefined);
    assert.equal(b.think, undefined);
    assert.equal(b.keep_alive, undefined);
  } finally { server.close(); }
});
