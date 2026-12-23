"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mapError } = require("../../src/ai/errors.js");

test("模型错误归一：鉴权 / 配额 / 模型 / 内容 / 超时 / 未支持", () => {
  assert.equal(mapError("401 Unauthorized"), "E_AI_AUTH");
  assert.equal(mapError("invalid api key"), "E_AI_AUTH");
  assert.equal(mapError("403 Forbidden"), "E_AI_AUTH");
  assert.equal(mapError("429 Too Many Requests"), "E_AI_QUOTA");
  assert.equal(mapError("insufficient quota"), "E_AI_QUOTA");
  assert.equal(mapError("model not found"), "E_AI_NO_MODEL");
  assert.equal(mapError("content policy violation"), "E_AI_BLOCKED");
  assert.equal(mapError("request timed out"), "E_AI_TIMEOUT");
  assert.equal(mapError("tools not supported by this model"), "E_AI_UNSUPPORTED");
  assert.equal(mapError("Connection error.: connect ECONNREFUSED 127.0.0.1:1234"), "E_AI_DOWN");
  assert.equal(mapError("", { status: 404 }), "E_AI_NO_MODEL");
  assert.equal(mapError("", { stopReason: "aborted" }), "E_AI_TIMEOUT");
  assert.equal(mapError("fetch failed"), "E_AI_DOWN");
});
