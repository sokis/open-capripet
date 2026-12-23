"use strict";
// 用真实 vendored pi-agent + 本机假 SSE 服务验证：system 不丢、sections 每轮替换、
// 长历史在真实 hook 里被压缩并把旧事实带进 system。只有 loopback，不碰外网。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createAiSession } = require("../../src/ai/session.js");

function sse(res, text) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const c of [
    { id: "test", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "test", object: "chat.completion.chunk", model: "gate-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: {} },
  ]) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

test("真实 pi agent：sections 不重建、历史不丢 system，长对话压缩后旧事实还在上下文里", async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { body = {}; }
      requests.push(Array.isArray(body.messages) ? body.messages : []);
      sse(res, "门禁回复");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-session-vendor-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "gate-model",
    baseUrl: `http://127.0.0.1:${port}`,
    thinkingLevel: "off", timeoutMs: 5000,
    features: { tools: true, images: false, contextWindow: 1536, maxTokens: 200 },
  }), "utf8");
  const seeded = [{ role: "user", content: [{ type: "text", text: "记住暗号：青柠" }] }];
  for (let i = 0; i < 80; i++) {
    seeded.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: `历史${i}：${"旧内容".repeat(20)}` }] });
    seeded.push({ role: "user", content: [{ type: "text", text: `继续${i}` }] });
  }
  fs.writeFileSync(path.join(dir, "agent", "session.json"), JSON.stringify({ version: 1, messages: seeded }), "utf8");
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
  });
  try {
    const r1 = await session.prompt({
      system: "稳定人设", sections: { memory: "记住青柠", presence: "场景：A" }, text: "现在呢",
    });
    assert.equal(r1.ok, true);
    const first = requests.at(-1) || [];
    const sys1 = first.find((m) => m && (m.role === "system" || m.role === "developer"));
    assert.ok(sys1, "system 消息必须存在（恢复历史时不能把 prompt 丢掉）");
    const sysText1 = typeof sys1.content === "string" ? sys1.content : JSON.stringify(sys1.content);
    assert.match(sysText1, /稳定人设/);
    assert.match(sysText1, /场景：A/);
    assert.match(sysText1, /青柠/, "压缩后的旧事实要进 system 摘要");
    assert.ok(first.length < seeded.length, "请求里的对话条数要被压缩");
    assert.equal(fs.existsSync(path.join(dir, "agent", "session-summary.json")), true, JSON.stringify(session.debug()));
    const builds = session.debug().rebuilds;

    const r2 = await session.prompt({
      system: "稳定人设", sections: { memory: "记住青柠", presence: "场景：B" }, text: "再问一次",
    });
    assert.equal(r2.ok, true);
    assert.equal(session.debug().rebuilds, builds, "场景变化不能重建 Agent");
    const second = requests.at(-1) || [];
    const sys2 = second.find((m) => m && (m.role === "system" || m.role === "developer"));
    const sysText2 = typeof sys2.content === "string" ? sys2.content : JSON.stringify(sys2.content);
    assert.match(sysText2, /场景：B/);
    assert.match(sysText2, /稳定人设/);
  } finally {
    server.close();
  }
});

test("真实 pi agent：单次请求超时由 provider 超时触发，不等到整轮预算", async () => {
  const server = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      const timer = setTimeout(() => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: [DONE]\n\n");
        res.end();
      }, 2500);
      req.on("close", () => clearTimeout(timer));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-request-timeout-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "gate-model",
    baseUrl: `http://127.0.0.1:${port}`,
    timeoutMs: 1000, runTimeoutMs: 10000,
    features: { tools: true, images: false },
  }), "utf8");
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
  });
  try {
    const started = Date.now();
    const r = await session.prompt({ system: "人设", text: "慢慢回" });
    const elapsed = Date.now() - started;
    assert.equal(r.ok, false);
    assert.equal(r.code, "E_AI_TIMEOUT");
    assert.ok(elapsed < 2400, `应在单请求超时后结束，实际 ${elapsed}ms`);
    assert.equal(fs.existsSync(path.join(dir, "agent", "session.json")), false, "超时不落 partial");
  } finally {
    server.close();
  }
});
