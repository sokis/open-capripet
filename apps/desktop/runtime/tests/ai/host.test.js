"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createAiHost, validateMessages } = require("../../src/ai/host.js");

function tempUserData(ai) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-host-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify(ai), "utf8");
  return dir;
}

test("validateMessages 拒绝空/非法 role/超长", () => {
  assert.ok(validateMessages([]));
  assert.ok(validateMessages([{ role: "nope", content: "x" }]));
  assert.ok(validateMessages([{ role: "user", content: "x".repeat(70 * 1024) }]));
  assert.equal(validateMessages([{ role: "user", content: "x" }]), null);
});

test("未配置 agentEndpoint 时 agent 返回 E_AI_NO_AGENT，并通知 failed 语义态", async () => {
  const dir = tempUserData({ ollamaBaseUrl: "http://127.0.0.1:9" });
  const seen = [];
  const host = createAiHost({
    userData: dir,
    onAgentState: (name, info) => seen.push({ name, ...info }),
  });
  const r = await host.agent({ messages: [{ role: "user", content: "hi" }] });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_NO_AGENT");
  assert.equal(seen[0].name, "failed");
  assert.equal(seen[0].reason, "E_AI_NO_AGENT");
  assert.equal(seen[0].holdMs, 1800);
});

test("非本机地址返回 E_AI_ENDPOINT", async () => {
  const dir = tempUserData({ ollamaBaseUrl: "http://10.1.2.3:11434" });
  const host = createAiHost({ userData: dir });
  const r = await host.chat({ messages: [{ role: "user", content: "hi" }] });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_ENDPOINT");
});

test("chat 参数非法返回 E_ARGS，不发请求", async () => {
  const dir = tempUserData({ ollamaBaseUrl: "http://127.0.0.1:9" });
  const host = createAiHost({ userData: dir });
  const r = await host.chat({ messages: [] });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_ARGS");
});

test("chat 失败也记 chat.turn，且字段只有计数不含文本", async () => {
  const dir = tempUserData({ ollamaBaseUrl: "http://127.0.0.1:9" });
  const events = [];
  const host = createAiHost({
    userData: dir,
    emit: (domain, kind, fields) => events.push([domain, kind, fields]),
  });
  // 直接验证 emit 形状：用一个能连通的假路由不在此测（ollama-tools 已覆盖），
  // 这里只断言失败路径也记 turn 且字段仅计数。
  await host.chat({ messages: [{ role: "user", content: "机密文本" }] });
  assert.equal(events[0][1], "chat.turn");
  assert.deepEqual(Object.keys(events[0][2]).sort(), ["ms", "ok", "tools"]);
  assert.ok(!JSON.stringify(events).includes("机密文本"));
});

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`enc:${Buffer.from(String(s), "utf8").toString("base64")}`, "utf8"),
    decryptString: (buf) => Buffer.from(String(buf).replace(/^enc:/, ""), "base64").toString("utf8"),
  };
}

test("云端模型：同意 + Key + 配置读写；Key 不回传；chat 走配置的 provider", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-host-cloud-"));
  const calls = [];
  const events = [];
  const host = createAiHost({
    userData: dir,
    safeStorage: fakeSafeStorage(),
    emit: (domain, kind, fields) => events.push([domain, kind, fields]),
    agentModule: {
      petChat: async (opts) => { calls.push(opts); return { text: "云端回复", toolCalls: [] }; },
    },
  });
  const set = host.configSet({ provider: "deepseek", model: "deepseek-chat", consent: true });
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.equal(set.config.consent, true);
  const key = host.keySet("deepseek", "sk-secret-9876");
  assert.equal(key.ok, true);
  const view = host.configGet();
  const blob = JSON.stringify(view);
  assert.ok(!blob.includes("sk-secret-9876"), "配置读取不得包含 Key");
  assert.equal(view.config.hasKey, true);
  assert.equal(view.config.keyHint, "••••9876");
  assert.ok(view.providers.some((p) => p.id === "deepseek"));
  const r = await host.chat({ messages: [{ role: "user", content: "你好" }] });
  assert.equal(r.ok, true);
  assert.equal(r.text, "云端回复");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, "deepseek");
  assert.equal(calls[0].modelId, "deepseek-chat");
  assert.equal(calls[0].apiKey, "sk-secret-9876");
  assert.ok(!JSON.stringify(events).includes("sk-secret-9876"), "遥测不得包含 Key");
  assert.ok(!JSON.stringify(events).includes("你好"), "遥测不得包含聊天文本");
});

test("云端未同意：chat 返回 E_AI_CONSENT 且不发模型请求", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-host-consent-"));
  let called = 0;
  const host = createAiHost({
    userData: dir,
    safeStorage: fakeSafeStorage(),
    agentModule: { petChat: async () => { called += 1; return { text: "x", toolCalls: [] }; } },
  });
  assert.equal(host.configSet({ provider: "openai", model: "gpt-4.1", consent: false }).ok, true);
  assert.equal(host.keySet("openai", "sk-xyz").ok, true);
  const r = await host.chat({ messages: [{ role: "user", content: "嗨" }] });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_CONSENT");
  assert.equal(called, 0);
});

test("云端测试连接也先过同意检查，错误带 code", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-host-test-"));
  let called = 0;
  const host = createAiHost({
    userData: dir,
    agentModule: { testPetProvider: async () => { called += 1; return { ok: true, text: "OK" }; } },
  });
  assert.equal(host.configSet({ provider: "openai", model: "gpt-4.1", consent: false }).ok, true);
  const r = await host.test();
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_CONSENT");
  assert.equal(called, 0);
});

test("模型目录请求拒绝重定向（避免 Key 被带到另一个地址）", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(302, { location: "http://127.0.0.1:1/redirected" });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-host-redirect-"));
    const host = createAiHost({ userData: dir });
    const set = host.configSet({ provider: "custom", model: "m", baseUrl: `http://127.0.0.1:${port}/v1` });
    assert.equal(set.ok, true, JSON.stringify(set));
    const r = await host.models("custom");
    assert.equal(r.ok, false);
    assert.equal(r.code, "E_AI_ENDPOINT");
  } finally {
    server.close();
  }
});

test("host.agent 串行处理：运行中第二条先排队，第一条结束后才开始", async () => {
  const dir = tempUserData({ ollamaBaseUrl: "http://127.0.0.1:9", model: "test-model" });
  const order = [];
  let releaseFirst;
  let promptCount = 0;
  const createAgent = () => {
    const state = { messages: [] };
    return {
      agent: {
        state,
        prompt: async (text) => {
          promptCount += 1;
          order.push(text);
          if (promptCount === 1) await new Promise((resolve) => { releaseFirst = resolve; });
          state.messages.push({ role: "user", content: [{ type: "text", text }] });
          state.messages.push({
            role: "assistant", stopReason: "stop", content: [{ type: "text", text: `回复${text}` }],
          });
        },
        abort: () => { if (releaseFirst) releaseFirst(); },
      },
    };
  };
  const host = createAiHost({
    userData: dir,
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    createAgent,
    onBeat: () => {},
  });
  const first = host.agent({ text: "一" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const second = host.agent({ text: "二" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(order, ["一"], "第二条不得与第一条重叠");
  releaseFirst();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.deepEqual(order, ["一", "二"], "第一条结束后才处理排队消息");
});

test("本机 Ollama 的 chat/test 不探测 safeStorage 或钥匙串", async () => {
  const dir = tempUserData({ ollamaBaseUrl: "http://127.0.0.1:9", model: "test-model" });
  let safeCalls = 0;
  let keychainCalls = 0;
  const safe = {
    isEncryptionAvailable: () => { safeCalls += 1; return false; },
    encryptString: () => Buffer.from(""),
    decryptString: () => "",
  };
  const keychain = {
    available: () => { keychainCalls += 1; return true; },
    get: () => "", set: () => {}, clear: () => {},
  };
  const host = createAiHost({
    userData: dir, safeStorage: safe, keychain,
    agentModule: {
      petChat: async () => ({ text: "本机回复", toolCalls: [] }),
      testPetProvider: async () => ({ ok: true, text: "OK" }),
    },
  });
  const chat = await host.chat({ messages: [{ role: "user", content: "你好" }] });
  assert.equal(chat.ok, true);
  const testResult = await host.test();
  assert.equal(testResult.ok, true);
  assert.equal(safeCalls, 0);
  assert.equal(keychainCalls, 0);
});
