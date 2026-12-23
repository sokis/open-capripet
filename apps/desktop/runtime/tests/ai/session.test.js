"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createAiSession, mapError } = require("../../src/ai/session.js");

function fakeAgentFactory(record) {
  record.creations = [];
  return (opts) => {
    record.opts = opts;
    record.creations.push(opts);
    const state = { messages: Array.isArray(opts.messages) ? [...opts.messages] : [] };
    return {
      agent: {
        state,
        prompt: async (text) => {
          if (record.onPrompt) return record.onPrompt(text, state, opts);
          state.messages.push({ role: "user", content: [{ type: "text", text }] });
          state.messages.push({
            role: "assistant",
            stopReason: "stop",
            content: [{ type: "text", text: `回复：${text}` }],
          });
        },
        abort: () => {},
      },
    };
  };
}

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-session-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    ollamaBaseUrl: "http://127.0.0.1:11434", model: "test-model",
  }), "utf8");
  const record = {};
  const calls = [];
  const events = [];
  const session = createAiSession({
    userData: dir,
    log: () => {},
    emit: (d, k, f) => events.push([d, k, f]),
    petControl: {
      query: () => ({ pos: { x: 1, y: 2 }, states: ["idle", "sleep", "greet"] }),
      command: (cmd) => { calls.push(cmd); return { ok: true }; },
      on: () => {},
    },
    createAgent: fakeAgentFactory(record),
    ...extra,
  });
  return { dir, record, calls, events, session };
}

test("prompt 走单会话并落盘 transcript", async () => {
  const { dir, session } = setup();
  const r = await session.prompt({ system: "人设", text: "你好" });
  assert.equal(r.ok, true);
  assert.equal(r.text, "回复：你好");
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "agent", "session.json"), "utf8"));
  assert.equal(saved.messages.length, 2);
  assert.equal(saved.messages[0].role, "user");
});

test("pet_pose 的可用状态来自 petControl.query().states（含已启用 DLC，动态不写死）", async () => {
  const { session, record } = setup({
    petControl: {
      query: () => ({ pos: { x: 1, y: 2 }, states: ["idle", "surf", "poseidon"] }),
      command: () => ({ ok: true }),
      on: () => {},
    },
  });
  const r = await session.prompt({ system: "人设", text: "去冲浪" });
  assert.equal(r.ok, true);
  const pose = (record.opts.tools || []).find((t) => t.name === "pet_pose");
  assert.ok(pose, "缺少 pet_pose 工具");
  assert.deepEqual(pose.parameters.properties.state.enum, ["idle", "surf", "poseidon"]);
});

test("text_delta 与工具开始事件在完成前回抛", async () => {
  let listener = null;
  const state = { messages: [] };
  const { session } = setup({
    createAgent: () => ({
      agent: {
        state,
        subscribe: (fn) => { listener = fn; return () => { listener = null; }; },
        prompt: async () => {
          listener?.({
            type: "message_update",
            assistantMessageEvent: {
              type: "text_delta",
              partial: { content: [{ type: "text", text: "半句" }] },
            },
          });
          listener?.({ type: "tool_execution_start", toolName: "pet_move" });
          state.messages.push({
            role: "assistant", stopReason: "stop",
            content: [{ type: "text", text: "半句够了" }],
          });
        },
        abort: () => {},
      },
    }),
  });
  const deltas = [], tools = [];
  const r = await session.prompt({
    text: "hi",
    onDelta: (text) => deltas.push(text),
    onTool: (name) => tools.push(name),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(deltas, ["半句"]);
  assert.deepEqual(tools, ["pet_move"]);
});

test("工具开始/结束与工具失败映射为 working/review/failed 语义事件", async () => {
  let listener = null;
  const state = { messages: [] };
  const { session } = setup({
    createAgent: () => ({
      agent: {
        state,
        subscribe: (fn) => { listener = fn; return () => { listener = null; }; },
        prompt: async () => {
          listener?.({ type: "tool_execution_start", toolName: "pet_move", toolCallId: "c1" });
          listener?.({ type: "tool_execution_end", toolName: "pet_move", isError: false, durationMs: 12 });
          listener?.({ type: "tool_execution_start", toolName: "pet_pose", toolCallId: "c2" });
          listener?.({ type: "tool_execution_end", toolName: "pet_pose", isError: true });
          state.messages.push({
            role: "assistant", stopReason: "stop",
            content: [{ type: "text", text: "做完了" }],
          });
        },
        abort: () => {},
      },
    }),
  });
  const semantic = [];
  const r = await session.prompt({
    text: "hi",
    onAgentState: (name, info) => semantic.push({ name, ...info }),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(semantic.map((x) => x.name), ["working", "review", "working", "failed"]);
  assert.equal(semantic[0].tool, "pet_move");
  assert.equal(semantic[1].phase, "end");
  assert.equal(semantic[1].isError, false);
  assert.equal(semantic[3].isError, true);
  assert.equal(semantic[3].holdMs, 1800);
});

test("重建 session 时恢复上一次的 messages（同一会话）", async () => {
  const { dir, record, session } = setup();
  await session.prompt({ system: "人设", text: "记住暗号青柠" });
  const second = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    createAgent: fakeAgentFactory(record),
  });
  await second.prompt({ system: "人设", text: "暗号是什么" });
  assert.equal(record.opts.messages.length, 2);
  assert.equal(record.opts.messages[0].role, "user");
});

test("模型错误映射为 E_AI_DOWN", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-session-"));
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    ollamaBaseUrl: "http://127.0.0.1:11434", model: "test-model",
  }), "utf8");
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    createAgent: () => ({
      agent: {
        state: { messages: [] },
        prompt: async () => {
          throw Object.assign(new Error("fetch failed"), { code: "E_AI_DOWN" });
        },
        abort: () => {},
      },
    }),
  });
  const semantic = [];
  const r = await session.prompt({
    text: "hi",
    onAgentState: (name, info) => semantic.push({ name, ...info }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_DOWN");
  assert.equal(semantic[0].name, "failed");
  assert.equal(semantic[0].reason, "E_AI_DOWN");
  assert.equal(mapError("model not found"), "E_AI_NO_MODEL");
  assert.equal(mapError("fetch failed"), "E_AI_DOWN");
});

test("工具 execute 真正调用 petControl", async () => {
  const { record, calls, session } = setup();
  await session.prompt({ text: "hi" });
  const move = record.opts.tools.find((t) => t.name === "pet_move");
  const out = await move.execute("call-1", { x: 11, y: 22 });
  assert.deepEqual(calls[0], { type: "move", x: 11, y: 22 });
  assert.equal(out.content[0].type, "text");
  assert.match(out.content[0].text, /"ok":true/);
});

test("reset 清空 transcript 并删除文件", async () => {
  const { dir, session } = setup();
  await session.prompt({ text: "hi" });
  session.reset();
  assert.equal(fs.existsSync(path.join(dir, "agent", "session.json")), false);
  const r = await session.prompt({ text: "重新开始" });
  assert.equal(r.ok, true);
});

test("system 变化时重建 Agent，使用最新上下文并保留历史", async () => {
  const { record, session } = setup();
  await session.prompt({ system: "场景A", text: "第一条" });
  await session.prompt({ system: "场景B", text: "第二条" });
  assert.equal(record.creations.length, 2);
  assert.equal(record.creations[1].systemPrompt, "场景B");
  assert.deepEqual(record.creations[1].messages.map((m) => m.role), ["user", "assistant"]);
  assert.equal(record.creations[1].messages[0].content[0].text, "第一条");
});

test("system 未变化时复用同一 Agent，不重建", async () => {
  const { record, session } = setup();
  await session.prompt({ system: "场景A", text: "一" });
  await session.prompt({ system: "场景A", text: "二" });
  assert.equal(record.creations.length, 1);
});

test("重启后以最新 system 为准，旧 system 消息不进入历史", async () => {
  const { dir, record, session } = setup();
  fs.writeFileSync(path.join(dir, "agent", "session.json"), JSON.stringify({
    version: 1,
    messages: [
      { role: "system", content: "场景A" },
      { role: "user", content: [{ type: "text", text: "历史问题" }] },
      { role: "assistant", content: [{ type: "text", text: "历史回答" }] },
    ],
  }), "utf8");
  await session.prompt({ system: "场景B", text: "现在" });
  assert.equal(record.opts.systemPrompt, "场景B");
  assert.deepEqual(record.opts.messages.map((m) => m.role), ["user", "assistant"]);
});

test("模型变化时重建并采用最新 system", async () => {
  const { dir, record, session } = setup();
  await session.prompt({ system: "场景A", text: "一" });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    ollamaBaseUrl: "http://127.0.0.1:11434", model: "other-model",
  }), "utf8");
  await session.prompt({ system: "场景B", text: "二" });
  assert.equal(record.creations.length, 2);
  assert.equal(record.creations[1].modelId, "other-model");
  assert.equal(record.creations[1].systemPrompt, "场景B");
});

test("pet_pose 只提供并允许真实包状态", async () => {
  const { record, calls, session } = setup();
  await session.prompt({ text: "hi" });
  const pose = record.opts.tools.find((t) => t.name === "pet_pose");
  assert.deepEqual(pose.parameters.properties.state.enum, ["idle", "sleep", "greet"]);
  const bad = await pose.execute("call-bad", { state: "rest" });
  assert.match(bad.content[0].text, /E_ARGS/);
  assert.equal(calls.length, 0);
  const good = await pose.execute("call-good", { state: "sleep" });
  assert.match(good.content[0].text, /"ok":true/);
  assert.deepEqual(calls[0], { type: "pose", state: "sleep" });
});

test("工具只说了一句话时面板显示实际文本而不是空省略号", async () => {
  const { record, session } = setup();
  record.onPrompt = async (text, state, opts) => {
    state.messages.push({ role: "user", content: [{ type: "text", text }] });
    const say = opts.tools.find((t) => t.name === "pet_say");
    await say.execute("call-say", { text: "休息吧，我在这儿。", tone: "calm" });
    state.messages.push({ role: "assistant", stopReason: "stop", content: [] });
  };
  const r = await session.prompt({ text: "我累了" });
  assert.equal(r.ok, true);
  assert.equal(r.text, "休息吧，我在这儿。");
});

test("工具被接受但没有文字时返回中性回执", async () => {
  const { record, session } = setup();
  record.onPrompt = async (text, state, opts) => {
    state.messages.push({ role: "user", content: [{ type: "text", text }] });
    const follow = opts.tools.find((t) => t.name === "pet_follow");
    await follow.execute("call-follow", { target: "cursor", on: false });
    state.messages.push({ role: "assistant", stopReason: "stop", content: [] });
  };
  const r = await session.prompt({ text: "停止跟随" });
  assert.equal(r.ok, true);
  assert.equal(r.text, "已按你的要求发出动作指令。");
});

test("timeoutMs 只管单次请求：整轮超过 timeoutMs 但单轮预算内仍成功", async () => {
  const { dir, record, session } = setup();
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    ollamaBaseUrl: "http://127.0.0.1:11434", model: "test-model", timeoutMs: 1000, runTimeoutMs: 5000,
  }), "utf8");
  record.onPrompt = async (text, state) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    state.messages.push({ role: "user", content: [{ type: "text", text }] });
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "慢一点也答完了" }] });
  };
  const r = await session.prompt({ text: "慢慢来" });
  assert.equal(r.ok, true);
  assert.equal(r.text, "慢一点也答完了");
  assert.equal(record.opts.timeoutMs, 1000, "单请求超时传给 pi agent");
});

test("一次 run 有总预算：超过 runTimeoutMs 会中止并回滚", async () => {
  const { dir, session } = setup();
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    ollamaBaseUrl: "http://127.0.0.1:11434", model: "test-model", timeoutMs: 1000, runTimeoutMs: 1000,
  }), "utf8");
  let finish;
  let aborted = false;
  const state = { messages: [] };
  const session2 = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    createAgent: () => ({
      agent: {
        state,
        prompt: async (text) => {
          state.messages.push({ role: "user", content: [{ type: "text", text }] });
          await new Promise((resolve) => { finish = resolve; });
        },
        abort: () => { aborted = true; finish && finish(); },
      },
    }),
  });
  const semantic = [];
  const r = await session2.prompt({
    text: "久等",
    onAgentState: (name, info) => semantic.push({ name, ...info }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_TIMEOUT");
  assert.equal(aborted, true);
  assert.equal(semantic.at(-1).name, "failed");
  assert.deepEqual(state.messages, []);
  assert.equal(fs.existsSync(path.join(dir, "agent", "session.json")), false);
  void session;
});

test("用户取消：回滚本轮、不落 partial，返回 E_AI_ABORTED", async () => {
  const { dir } = setup();
  let finish;
  const state = { messages: [] };
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    createAgent: () => ({
      agent: {
        state,
        prompt: async (text) => {
          state.messages.push({ role: "user", content: [{ type: "text", text }] });
          state.messages.push({
            role: "assistant", stopReason: "stop", content: [{ type: "text", text: "只说到一半" }],
          });
          await new Promise((resolve) => { finish = resolve; });
        },
        abort: () => { finish && finish(); },
      },
    }),
  });
  const pending = session.prompt({ text: "停一下" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const abort = session.abort();
  assert.equal(abort.ok, true);
  assert.equal(abort.aborted, true);
  const r = await pending;
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_ABORTED");
  assert.deepEqual(state.messages, []);
  assert.equal(fs.existsSync(path.join(dir, "agent", "session.json")), false);
});

test("provider 自身返回 aborted：映射 E_AI_TIMEOUT 且不落 partial", async () => {
  const { dir, session } = setup();
  const state = { messages: [] };
  const s = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    createAgent: () => ({
      agent: {
        state,
        prompt: async (text) => {
          state.messages.push({ role: "user", content: [{ type: "text", text }] });
          state.messages.push({ role: "assistant", stopReason: "aborted", content: [] });
        },
        abort: () => {},
      },
    }),
  });
  const r = await s.prompt({ text: "被中止" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_TIMEOUT");
  assert.equal(fs.existsSync(path.join(dir, "agent", "session.json")), false);
  void session;
});

test("云端 provider：同意后把 provider 与宿主读出的 Key 传给运行时", async () => {
  const { dir, record, session } = setup({ credentials: { get: () => "sk-session-test" } });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "openai", model: "gpt-4.1",
    cloudConsent: { openai: "2026-12-17T08:00:00.000Z" },
  }), "utf8");
  const r = await session.prompt({ system: "人设", text: "云端你好" });
  assert.equal(r.ok, true);
  assert.equal(record.creations.length, 1);
  assert.equal(record.opts.provider, "openai");
  assert.equal(record.opts.modelId, "gpt-4.1");
  assert.equal(record.opts.apiKey, "sk-session-test");
});

test("云端未同意：prompt 返回 E_AI_CONSENT，不创建 Agent", async () => {
  const { dir, record, session } = setup();
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "deepseek", model: "deepseek-chat",
  }), "utf8");
  const r = await session.prompt({ system: "人设", text: "不该发请求" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_CONSENT");
  assert.equal(record.creations.length, 0);
});

test("切换 provider 保历史重建，采用新服务与新模型", async () => {
  const { dir, record, session } = setup({ credentials: { get: () => "sk-switch" } });
  await session.prompt({ system: "人设", text: "第一条" });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "openai", model: "gpt-4.1",
    cloudConsent: { openai: "2026-12-17T08:00:00.000Z" },
  }), "utf8");
  await session.prompt({ system: "人设", text: "第二条" });
  assert.equal(record.creations.length, 2);
  assert.equal(record.creations[1].provider, "openai");
  assert.equal(record.creations[1].modelId, "gpt-4.1");
  const roles = record.creations[1].messages.map((m) => m.role);
  assert.ok(roles.includes("user"));
  assert.ok(roles.includes("assistant"));
});

test("动态 sections 变化不重建 Agent，下一轮 prepareRequest 带最新 sections", async () => {
  const { record, session } = setup();
  await session.prompt({
    system: "稳定人设", sections: { memory: "记住青柠", presence: "场景：A" }, text: "一",
  });
  await session.prompt({
    system: "稳定人设", sections: { memory: "记住青柠", presence: "场景：B" }, text: "二",
  });
  assert.equal(record.creations.length, 1, "只有场景/情绪变化时不得重建");
  const prep = record.opts.prepareRequest({
    context: { messages: [{ role: "system", content: "稳定人设", timestamp: 0 }] },
  });
  const system = prep.context.messages[0];
  assert.equal(system.content, "稳定人设");
  assert.equal(system.sections.memory, "记住青柠");
  assert.equal(system.sections.presence, "场景：B");
});

test("关闭工具调用：不发 tools，并在 system section 明示", async () => {
  const { dir } = setup();
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "test-model",
    baseUrl: "http://127.0.0.1:11434", features: { tools: false, images: false },
  }), "utf8");
  const record = {};
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({ states: ["idle"] }), command: () => ({ ok: true }), on: () => {} },
    createAgent: fakeAgentFactory(record),
  });
  const r = await session.prompt({ system: "人设", text: "只聊天" });
  assert.equal(r.ok, true);
  assert.deepEqual(record.opts.tools, []);
  const prep = record.opts.prepareRequest({
    context: { messages: [{ role: "system", content: "人设", timestamp: 0 }] },
  });
  assert.match(prep.context.messages[0].sections.capabilities, /工具调用当前已关闭/);
});

test("切换 provider 时历史里的 thinking/signature 被剥掉，工具调用与结果保留", async () => {
  const { dir } = setup({ credentials: { get: () => "sk-switch" } });
  const record = {};
  record.onPrompt = async (text, state) => {
    state.messages.push({ role: "user", content: [{ type: "text", text }] });
    state.messages.push({
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "thinking", thinking: "保密推理", thinkingSignature: "sig-secret" },
        { type: "text", text: "准备移动", textSignature: "tsig" },
        { type: "toolCall", id: "call1", name: "pet_move", arguments: { x: 1, y: 2 }, thoughtSignature: "tsig2" },
      ],
    });
    state.messages.push({
      role: "toolResult", toolCallId: "call1", toolName: "pet_move",
      content: [{ type: "text", text: "{\"ok\":true}" }], isError: false,
    });
  };
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    credentials: { get: () => "sk-switch" },
    createAgent: fakeAgentFactory(record),
  });
  await session.prompt({ system: "人设", text: "第一轮" });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "openai", model: "gpt-4.1",
    cloudConsent: { openai: "2026-12-17T08:00:00.000Z" },
  }), "utf8");
  await session.prompt({ system: "人设", text: "第二轮" });
  const messages = record.creations[1].messages;
  const assistant = messages.find((m) => m.role === "assistant");
  assert.ok(assistant, "历史 assistant 仍在");
  assert.ok(!JSON.stringify(assistant).includes("保密推理"), "thinking 不应进入新 provider 历史");
  assert.ok(!JSON.stringify(assistant).includes("sig-secret"));
  assert.ok(assistant.content.some((c) => c.type === "toolCall" && c.id === "call1"));
  assert.ok(messages.some((m) => m.role === "toolResult" && m.toolCallId === "call1"));
});

test("长对话按上下文窗口压缩：旧事实进摘要，原文与摘要分开存放", async () => {
  const { dir } = setup();
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    version: 2, provider: "ollama", model: "test-model",
    baseUrl: "http://127.0.0.1:11434",
    features: { tools: true, images: false, contextWindow: 1024, maxTokens: 200 },
  }), "utf8");
  const seeded = [{ role: "user", content: [{ type: "text", text: "记住暗号：青柠" }] }];
  for (let i = 0; i < 80; i++) {
    seeded.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: `历史回复${i}：${"很长的旧内容".repeat(4)}` }] });
    seeded.push({ role: "user", content: [{ type: "text", text: `继续${i}` }] });
  }
  fs.writeFileSync(path.join(dir, "agent", "session.json"), JSON.stringify({ version: 1, messages: seeded }), "utf8");
  const record = {};
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    createAgent: fakeAgentFactory(record),
  });
  const r = await session.prompt({ system: "人设", text: "现在呢" });
  assert.equal(r.ok, true);
  const summaryFile = path.join(dir, "agent", "session-summary.json");
  assert.equal(fs.existsSync(summaryFile), true, "摘要单独落盘");
  const summary = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
  assert.match(summary.summary, /青柠/, "旧事实进入摘要");
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "agent", "session.json"), "utf8"));
  assert.ok(saved.messages.length < seeded.length + 2, "原文被压缩");
  const prep = record.opts.prepareRequest({
    context: { messages: [{ role: "system", content: "人设", timestamp: 0 }] },
  });
  assert.match(prep.context.messages[0].sections.history, /青柠/);
  const transformed = await record.opts.transformContext([
    { role: "system", content: "人设", timestamp: 0 },
    ...saved.messages.map((m) => ({ ...m })),
  ]);
  assert.match(JSON.stringify(transformed[0].sections.history), /青柠/);
});

test("本机 Ollama 不读取 API Key 凭据（不因聊天去碰钥匙串）", async () => {
  let gets = 0;
  const { session } = setup({
    credentials: { get: () => { gets += 1; return ""; } },
  });
  const r = await session.prompt({ system: "人设", text: "本地聊一句" });
  assert.equal(r.ok, true);
  assert.equal(gets, 0);
});

test("记忆能力开启：bot_remember / bot_add_rule 只生成待确认提议，不直接写记忆", async () => {
  const mem = require("../../src/companion/memory.js");
  const memDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-memory-"));
  const store = mem.createMemory({ dir: memDir });
  const { session, record } = setup({ getMemory: () => store });
  const r = await session.prompt({ system: "人设", text: "我喜欢青柠" });
  assert.equal(r.ok, true);
  const names = (record.opts.tools || []).map((t) => t.name);
  assert.ok(names.includes("bot_remember"), "记忆开启时应提供提议记住工具");
  assert.ok(names.includes("bot_add_rule"), "记忆开启时应提供提议约定工具");
  const remember = record.opts.tools.find((t) => t.name === "bot_remember");
  const rule = record.opts.tools.find((t) => t.name === "bot_add_rule");
  const out1 = await remember.execute("c1", { text: "用户喜欢青柠", kind: "preference" });
  assert.equal(out1.details.ok, true);
  assert.equal(out1.details.pending, true, "工具只能生成待确认提议");
  let pub = store.statePublic();
  assert.equal(pub.facts.length, 0, "确认前不能写事实");
  assert.equal(pub.proposals.length, 1);
  assert.equal(pub.proposals[0].kind, "preference");
  const out2 = await rule.execute("c2", { text: "上午九点前别催我" });
  assert.equal(out2.details.ok, true);
  assert.equal(store.statePublic().agreements.length, 0, "确认前不能写约定");
  assert.equal(store.statePublic().proposals.length, 2);
  store.resolveProposal(pub.proposals[0].id, true);
  assert.equal(store.statePublic().facts[0].text, "用户喜欢青柠");
  assert.equal(store.statePublic().facts[0].source, "proposal");
  assert.equal(store.statePublic().agreements.length, 0);
});

test("记忆能力开关会让工具列表重建：关闭时没有 bot_*，开启后才出现", async () => {
  const mem = require("../../src/companion/memory.js");
  const memDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-memory-toggle-"));
  let store = null;
  const { session, record } = setup({ getMemory: () => store });
  await session.prompt({ system: "人设", text: "第一条" });
  assert.equal((record.opts.tools || []).some((t) => t.name.startsWith("bot_")), false);
  const builds1 = record.creations.length;
  store = mem.createMemory({ dir: memDir });
  await session.prompt({ system: "人设", text: "第二条" });
  assert.equal(record.creations.length, builds1 + 1, "记忆开启后工具变化应重建 Agent");
  assert.ok(record.opts.tools.some((t) => t.name === "bot_remember"));
  await session.prompt({ system: "人设", text: "第三条" });
  assert.equal(record.creations.length, builds1 + 1, "能力状态没变就不重建");
});

test("tool_execution_end 把工具名/成败/耗时交给 onToolResult（供宿主写工作日志）", async () => {
  let listener = null;
  const state = { messages: [] };
  const { session } = setup({
    createAgent: () => ({
      agent: {
        state,
        subscribe: (fn) => { listener = fn; return () => { listener = null; }; },
        prompt: async () => {
          listener?.({ type: "tool_execution_end", toolName: "pet_move", isError: false, durationMs: 12 });
          listener?.({ type: "tool_execution_end", toolName: "pet_pose", isError: true });
          state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "好了" }] });
        },
        abort: () => {},
      },
    }),
  });
  const got = [];
  const r = await session.prompt({ text: "hi", onToolResult: (name, info) => got.push({ name, ...info }) });
  assert.equal(r.ok, true);
  assert.equal(typeof got[0].runId, "string");
  assert.equal(got[0].runId, got[1].runId, "同一轮的工具事件共用 runId");
  const slim = got.map(({ runId, ...rest }) => rest);
  assert.deepEqual(slim, [
    { name: "pet_move", ok: true, ms: 12 },
    { name: "pet_pose", ok: false },
  ]);
});

test("bot 工具加入工具表并走 beforeToolCall：等待审批、拒绝时 block（模型仍能继续）", async () => {
  let asked = 0;
  const approvals = {
    hasAllow: () => false,
    timeoutMs: () => 1000,
    request: async (req) => { asked += 1; assert.equal(req.tool, "open_url"); return { decision: "deny" }; },
  };
  const bot = {
    defs: [{
      name: "open_url", label: "打开链接", description: "open", parameters: { url: { type: "string" } },
      required: ["url"], summary: () => "打开链接", risk: "medium", policy: "ask", run: async () => ({ ok: true }),
    }],
    describe: () => ({ label: "打开链接", summary: "打开链接：https://example.com", risk: "medium", policy: "ask", canSession: true }),
    approvals,
  };
  const { session, record } = setup({ bot });
  record.onPrompt = async (_text, state, opts) => {
    record.before = await opts.beforeToolCall(
      { toolCall: { name: "open_url", id: "call_a" }, args: { url: "https://example.com" } },
      new AbortController().signal,
    );
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "好的，不打开。" }] });
  };
  const semantic = [];
  const r = await session.prompt({ system: "人设", text: "打开链接", onAgentState: (n) => semantic.push(n) });
  assert.equal(r.ok, true);
  assert.equal(asked, 1);
  assert.ok((record.opts.tools || []).some((t) => t.name === "open_url"));
  assert.equal(record.before && record.before.block, true);
  assert.match(record.before.reason, /用户拒绝/);
  assert.ok(semantic.includes("waiting"), "等待审批时通知宠物 waiting");
});

test("maxToolCalls 限制一轮内的工具调用次数（超出的返回 block）", async () => {
  const bot = {
    defs: [],
    approvals: null,
    describe: () => ({ label: "工具", summary: "工具", risk: "low", policy: "allow", canSession: false }),
  };
  const { session, record } = setup({ bot });
  record.onPrompt = async (_text, state, opts) => {
    const out = [];
    for (let i = 0; i < 3; i += 1) {
      out.push(await opts.beforeToolCall(
        { toolCall: { name: "pet_query", id: "call_" + i }, args: {} },
        new AbortController().signal,
      ));
    }
    record.blocks = out;
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "够了" }] });
  };
  const r = await session.prompt({ system: "人设", text: "多查几次", maxToolCalls: 2 });
  assert.equal(r.ok, true);
  assert.equal(record.blocks[0], undefined);
  assert.equal(record.blocks[1], undefined);
  assert.equal(record.blocks[2] && record.blocks[2].block, true);
  assert.match(record.blocks[2].reason, /工具调用预算/);
});

test("budgetMs 可把单轮总预算压到比 runTimeoutMs 更短", async () => {
  const { dir } = setup();
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    ollamaBaseUrl: "http://127.0.0.1:11434", model: "test-model", timeoutMs: 1000, runTimeoutMs: 5000,
  }), "utf8");
  let finish;
  let aborted = false;
  const state = { messages: [] };
  const session = createAiSession({
    userData: dir, log: () => {}, emit: () => {},
    petControl: { query: () => ({}), command: () => ({}), on: () => {} },
    createAgent: () => ({
      agent: {
        state,
        prompt: async (text) => {
          state.messages.push({ role: "user", content: [{ type: "text", text }] });
          await new Promise((resolve) => { finish = resolve; });
        },
        abort: () => { aborted = true; finish && finish(); },
      },
    }),
  });
  const started = Date.now();
  const r = await session.prompt({ text: "久等", budgetMs: 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_AI_TIMEOUT");
  assert.equal(aborted, true);
  assert.ok(Date.now() - started < 2000, "budgetMs 应该比 5s 的 runTimeoutMs 先到");
});

test("sessionFile 指定独立任务 transcript，不碰主会话文件", async () => {
  const { dir, session } = setup({
    sessionFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ai-job-")), "j.session.json"),
  });
  await session.prompt({ system: "人设", text: "任务" });
  assert.equal(fs.existsSync(path.join(dir, "agent", "session.json")), false, "主会话文件不应出现");
});

test("screen_capture：未开启图片输入时 beforeToolCall 直接挡住；图片以 image block 传给模型", async () => {
  const d = {
    name: "screen_capture", label: "截屏给模型看", description: "截图", parameters: {}, required: [],
    risk: "high", policy: "ask", summary: () => "截屏",
    run: async () => ({ ok: true, width: 2, image: { data: "QUJD", mimeType: "image/png" } }),
  };
  const bot = {
    defs: [d], approvals: null,
    describe: () => ({ label: "截屏给模型看", summary: "截屏", risk: "high", policy: "ask", canSession: false }),
  };
  const { record, session } = setup({ bot });
  record.onPrompt = async (_text, state, opts) => {
    record.block = await opts.beforeToolCall(
      { toolCall: { name: "screen_capture", id: "c1" }, args: {} },
      new AbortController().signal,
    );
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "看不到" }] });
  };
  await session.prompt({ system: "人设", text: "截屏给我看" });
  assert.equal(record.block && record.block.block, true);
  assert.match(record.block.reason, /图片输入|不能截屏/);
  const tool = (record.opts.tools || []).find((t) => t.name === "screen_capture");
  assert.ok(tool);
  const out = await tool.execute("c2", {});
  assert.equal(out.content.length, 2);
  assert.equal(out.content[1].type, "image");
  assert.equal(out.content[1].data, "QUJD");
  assert.equal(out.content[1].mimeType, "image/png");
  assert.equal(out.content[0].text.includes("QUJD"), false, "base64 不应重复进文本块");
});

test("allowedTools 只允许列表内的工具；空数组连低风险工具也挡住", async () => {
  const bot = {
    defs: [], approvals: null,
    describe: () => ({ label: "工具", summary: "工具", risk: "low", policy: "allow", canSession: false }),
  };
  const { record, session } = setup({ bot });
  record.onPrompt = async (_text, state, opts) => {
    record.allowed = await opts.beforeToolCall(
      { toolCall: { name: "workspace_read", id: "a1" }, args: {} }, new AbortController().signal);
    record.notAllowed = await opts.beforeToolCall(
      { toolCall: { name: "open_url", id: "a2" }, args: {} }, new AbortController().signal);
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "好" }] });
  };
  await session.prompt({ system: "人设", text: "读", allowedTools: ["workspace_read"] });
  assert.equal(record.allowed, undefined);
  assert.equal(record.notAllowed && record.notAllowed.block, true);
  assert.match(record.notAllowed.reason, /当前技能没有允许工具 open_url/);
});

test("allowedTools 里的 B1 原生 plugin_task_* 不按 plugin_ 前缀误判为已停用插件工具", async () => {
  const bot = { defs: [], approvals: null };
  const { session } = setup({ bot });
  const r = await session.prompt({
    system: "人设", text: "看看插件任务", source: "routine", originKey: "routine:b1",
    allowedTools: ["plugin_task_list"],
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.notEqual(r.code, "E_TOOL_UNAVAILABLE");
});


test("runJournal：内嵌会话成功与失败都写回执，toolCalls 只数真正 execute 的工具", async () => {
  const recs = [];
  const journal = { add: (r) => recs.push(r) };
  const { session } = setup({ runJournal: journal });
  const r = await session.prompt({ text: "你好", originKey: "chat", label: "对话" });
  assert.equal(r.ok, true);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].status, "done");
  assert.equal(recs[0].source, "chat");
  assert.equal(recs[0].originKey, "chat");
  assert.equal(recs[0].toolCalls, 0);
  assert.equal(recs[0].code, undefined);

  const recs2 = [];
  const broken = setup({
    runJournal: { add: (x) => recs2.push(x) },
    createAgent: () => ({
      agent: {
        state: { messages: [] },
        prompt: async () => { throw Object.assign(new Error("offline"), { code: "E_AI_DOWN" }); },
        abort: () => {},
      },
    }),
  });
  const bad = await broken.session.prompt({ text: "会失败", originKey: "chat" });
  assert.equal(bad.ok, false);
  assert.equal(recs2.length, 1);
  assert.equal(recs2[0].status, "failed");
  assert.equal(recs2[0].code, "E_AI_DOWN");
});

test("runJournal：用户取消记 cancelled，超时记 timeout", async () => {
  const recs = [];
  const make = () => {
    let finish = null;
    const state = { messages: [] };
    const session = setup({
      runJournal: { add: (r) => recs.push(r) },
      createAgent: () => ({
        agent: {
          state,
          prompt: async () => { await new Promise((resolve) => { finish = resolve; }); },
          abort: () => { finish && finish(); },
        },
      }),
    }).session;
    return { session };
  };
  const a = make();
  const pending = a.session.prompt({ text: "先等", originKey: "chat" });
  await new Promise((r) => setTimeout(r, 20));
  a.session.abort();
  const r1 = await pending;
  assert.equal(r1.code, "E_AI_ABORTED");
  assert.equal(recs.at(-1).status, "cancelled");

  const b = make();
  const r2 = await b.session.prompt({ text: "超时", originKey: "chat", budgetMs: 1000 });
  assert.equal(r2.code, "E_AI_TIMEOUT");
  assert.equal(recs.at(-1).status, "timeout");
});

test("runJournal：实际 execute 才计 toolCalls；未执行的不会计入", async () => {
  const recs = [];
  let stateRef = null;
  const { record, session } = setup({
    runJournal: { add: (r) => recs.push(r) },
  });
  record.onPrompt = async (_text, state, opts) => {
    stateRef = state;
    const t = (opts.tools || []).find((x) => x.name === "pet_query");
    await t.execute("call_1", {});
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }] });
  };
  const r = await session.prompt({ text: "看看状态", originKey: "chat" });
  assert.equal(r.ok, true);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].toolCalls, 1);
  assert.ok(recs[0].toolAttempts >= 0);
  assert.ok(stateRef);
});

test("reset 只取消 chat 来源的审批，不调用 cancelAll", () => {
  const calls = [];
  const approvals = {
    cancelOrigin: (o) => calls.push(o),
    cancelAll: () => calls.push("ALL"),
    peekAllow: () => false,
    hasAllow: () => false,
  };
  const { session } = setup({ bot: { defs: [], approvals, describe: () => ({ label: "x", summary: "x", risk: "low", policy: "allow" }) } });
  session.reset();
  assert.deepEqual(calls, ["chat"]);
});

test("workspace_write 成功执行后在 prompt 结果里留下 artifacts", async () => {
  const { record, session } = setup({
    bot: {
      defs: [{ name: "workspace_write", run: async () => ({ ok: true, path: "notes/a.md", bytes: 1 }) }],
      approvals: null,
      describe: () => ({ label: "写入小桌子文件", summary: "x", risk: "low", policy: "allow", canSession: false }),
    },
  });
  record.onPrompt = async (_text, state, opts) => {
    await opts.tools.find((t) => t.name === "workspace_write").execute("call_w", { path: "notes/a.md", content: "x" });
    state.messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "写好了" }] });
  };
  const r = await session.prompt({ text: "写文件", originKey: "chat" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.artifacts, ["notes/a.md"]);
});
