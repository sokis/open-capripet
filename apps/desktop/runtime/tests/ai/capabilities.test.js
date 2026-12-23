"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveCapabilities, normalizeFeatures } = require("../../src/ai/capabilities.js");

const fakeModule = {
  getProviderModels: (id) => (id === "openai" ? [{
    id: "vision-model", name: "Vision", reasoning: true,
    input: ["text", "image"], contextWindow: 64000, maxTokens: 2048,
  }] : []),
};

test("目录声明优先：推理/图片/上下文窗口来自模型元数据", async () => {
  const caps = await resolveCapabilities({
    provider: "openai", model: "vision-model", features: { tools: false, images: true },
  }, { module: fakeModule, provider: "openai", modelId: "vision-model" });
  assert.equal(caps.thinking, true);
  assert.equal(caps.images, true);
  assert.equal(caps.tools, false);
  assert.equal(caps.contextWindow, 64000);
  assert.equal(caps.maxTokens, 2048);
});

test("features.images 关闭时即使模型能看图也不启用", async () => {
  const caps = await resolveCapabilities({
    provider: "openai", model: "vision-model", features: { tools: true, images: false },
  }, { module: fakeModule, provider: "openai", modelId: "vision-model" });
  assert.equal(caps.images, false);
});

test("本机/自定义模型缺目录元数据：安全默认值 + features 覆盖", async () => {
  const caps = await resolveCapabilities({
    provider: "custom", model: "local-model",
    features: { tools: true, images: true, contextWindow: 4096, maxTokens: 512 },
  }, { module: fakeModule });
  assert.equal(caps.thinking, false);
  assert.equal(caps.images, true);
  assert.equal(caps.contextWindow, 4096);
  assert.equal(caps.maxTokens, 512);
  assert.deepEqual(caps.input, ["text", "image"]);
});

test("features 非法值被收敛到安全默认", () => {
  assert.deepEqual(normalizeFeatures({ tools: "x", images: 1, contextWindow: 10, maxTokens: -1 }), {
    tools: true, images: false, contextWindow: 128000, maxTokens: 8192,
  });
});
