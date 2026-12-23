"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { describeAiStatus } = require("../../src/ai/status.js");
const { normalizeConfig } = require("../../src/ai/config.js");

const noModels = { getProviderModels: () => [] };

test("本机/自定义的聊天状态不探测凭据（状态栏刷新不碰钥匙串）", async () => {
  let calls = 0;
  const cfg = normalizeConfig({
    version: 2, provider: "custom", baseUrl: "http://127.0.0.1:11434", model: "m",
  });
  const st = await describeAiStatus({
    cfg, credentials: { status: () => { calls += 1; return { hasKey: true, hint: "••••9999" }; } },
    sessionCount: 0, agentModule: noModels,
  });
  assert.equal(calls, 0);
  assert.equal(st.hasKey, false);
  assert.equal(st.error, "");
});

test("需要 Key 的云端 provider 状态仍检查凭据", async () => {
  let calls = 0;
  const cfg = normalizeConfig({
    version: 2, provider: "deepseek", model: "deepseek-chat",
    cloudConsent: { deepseek: "2026-12-17T08:00:00.000Z" },
  });
  const st = await describeAiStatus({
    cfg, credentials: { status: () => { calls += 1; return { hasKey: false, hint: "" }; } },
    sessionCount: 0, agentModule: noModels,
  });
  assert.equal(calls, 1);
  assert.equal(st.error, "E_AI_NO_KEY");
});
