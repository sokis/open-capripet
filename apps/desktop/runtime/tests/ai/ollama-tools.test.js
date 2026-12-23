"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { ollamaChat, normalizeToolCalls } = require("../../src/ai/ollama.js");
const { PET_TOOLS } = require("../../src/ai/tools.js");

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

test("ollamaChat 解析 text 与 tool_calls", async () => {
  const { server, url } = await serve((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      message: {
        role: "assistant", content: "",
        tool_calls: [{ function: { name: "pet_move", arguments: { x: 1, y: 2 } } }],
      },
    }));
  });
  try {
    const out = await ollamaChat(
      { ollamaBaseUrl: url, model: "m", timeoutMs: 3000 },
      [{ role: "user", content: "x" }],
      null,
    );
    assert.equal(out.text, "");
    assert.deepEqual(out.toolCalls, [{ name: "pet_move", arguments: { x: 1, y: 2 } }]);
  } finally { server.close(); }
});

test("非本机地址拒绝为 E_AI_ENDPOINT", async () => {
  await assert.rejects(
    () => ollamaChat({ ollamaBaseUrl: "http://10.1.2.3:11434", model: "m", timeoutMs: 3000 }, [], null),
    (e) => e.code === "E_AI_ENDPOINT",
  );
});

test("连不上返回 E_AI_DOWN", async () => {
  await assert.rejects(
    () => ollamaChat({ ollamaBaseUrl: "http://127.0.0.1:9", model: "m", timeoutMs: 800 }, [], null),
    (e) => e.code === "E_AI_DOWN",
  );
});

test("normalizeToolCalls 丢弃无名项", () => {
  assert.deepEqual(
    normalizeToolCalls([{ function: { name: "a", arguments: {} } }, { function: {} }, null]),
    [{ name: "a", arguments: {} }],
  );
});

test("PET_TOOLS 与 docs/agent/tools.json 的 active pet.* 工具一一对应", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../../../docs/agent/tools.json"), "utf8"));
  const active = new Set(
    manifest.tools
      .filter((t) => t.status === "active" && t.id.startsWith("pet."))
      .map((t) => t.id.replace(".", "_")),
  );
  assert.deepEqual(new Set(PET_TOOLS.map((t) => t.function.name)), active);
});

test("PET_TOOLS 的参数键是清单参数的子集", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../../../docs/agent/tools.json"), "utf8"));
  const byName = new Map(
    manifest.tools.filter((t) => t.id.startsWith("pet.")).map((t) => [t.id.replace(".", "_"), t]),
  );
  for (const tool of PET_TOOLS) {
    const spec = byName.get(tool.function.name);
    assert.ok(spec, tool.function.name);
    const allowed = new Set(Object.keys(spec.params.properties || {}));
    for (const key of Object.keys(tool.function.parameters.properties || {})) {
      assert.ok(allowed.has(key), `${tool.function.name}.${key} 不在清单参数里`);
    }
  }
});
