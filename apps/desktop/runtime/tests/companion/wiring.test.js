"use strict";
// 「记住你」的接线守门：记忆只有一份真源，且确实接进了聊天、AI 上下文、问候与面板。
//
// 这里证明「谁在读/写同一份记忆」，不证明行为正确（行为归 --gate-memory 与单测）。
// 价值：任何一处改回「各存各的」，或忘记把摘要递给 AI，测试会红。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../../../..");
const RUNTIME = path.join(ROOT, "apps/desktop/runtime/src");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const hasBuiltinAI = fs.existsSync(path.join(ROOT, "plugins/builtin/ai-companion/main.js"));
const hasCompanionDlc = fs.existsSync(path.join(ROOT, "extensions/companion-dlc/actions.json"));
const itWithBuiltinAI = (name, fn) => (hasBuiltinAI ? it(name, fn) : it.skip(name, fn));
const itWithCompanionDlc = (name, fn) => (hasCompanionDlc ? it(name, fn) : it.skip(name, fn));

describe("记忆：单一真源与接线", () => {
  it("记忆只有 companion/memory.js 一份实现，宿主经 assistant.memory 持有", () => {
    const assistant = fs.readFileSync(path.join(RUNTIME, "assistant/index.js"), "utf8");
    assert.match(assistant, /createMemory\(\{ dir: path\.join\(userDataDir, 'companion'\)/,
      "AssistantService 没有按 companion 目录装配记忆");
    assert.match(assistant, /this\.memory = createMemory/, "记忆实例没有挂到 assistant 上");
    // 面板/聊天都不得自己再实现一份落盘。
    const files = ["chat/host.js", "ipc/index.js", "assistant/host.js"];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(RUNTIME, rel), "utf8");
      assert.doesNotMatch(src, /memory\.json/, `${rel} 不应直接读写 memory.json`);
    }
  });

  it("聊天入口把用户原话交给记忆（只抽规则，不存全文）", () => {
    const chat = fs.readFileSync(path.join(RUNTIME, "chat/host.js"), "utf8");
    assert.match(chat, /observeChat\(t\)/, "chatHost.send 没有观察记忆");
    const main = fs.readFileSync(path.join(RUNTIME, "main.js"), "utf8");
    assert.match(main, /observeChat: \(text\) => \{ if \(catalogRuntime\.featureOn\("pet\.memory"\) && assistant && assistant\.memory\) assistant\.memory\.observeChat\(text\); \}/,
      "main 没有把 chatHost 的 observeChat 接到 assistant.memory（并受 pet.memory 能力门控）");
  });

  itWithBuiltinAI("AI 上下文带记忆摘要，且内置 AI 插件真的读它", () => {
    const ctx = fs.readFileSync(path.join(RUNTIME, "assistant/context.js"), "utf8");
    assert.match(ctx, /memory: \(typeof featureEnabled !== "function" \|\| featureEnabled\("pet\.memory"\)\)/,
      "petContext 没有按 pet.memory 能力门控记忆摘要");
    assert.match(ctx, /assistant && assistant\.memory \? assistant\.memory\.digest\(\) : ''/, "petContext 没有注入记忆摘要");
    const plugin = read("plugins/builtin/ai-companion/main.js");
    assert.match(plugin, /if \(q\.memory\) sections\.memory/, "AI 插件没把记忆拼进 sections");
  });

  it("每日问候由宿主在 brief 上触发，一天只一次", () => {
    const host = fs.readFileSync(path.join(RUNTIME, "assistant/host.js"), "utf8");
    assert.match(host, /memory\.shouldGreet\(\)/, "没有每日首次问候判断");
    assert.match(host, /memory\.greeting\(\)/, "问候没有使用记忆");
    assert.match(host, /memory\.markGreeted\(\)/, "问候后没有记下当天已问候");
  });

  it("面板「宠物 › 记忆」存在且只经 IPC 读写", () => {
    const html = read("apps/desktop/runtime/src/renderer/assistant.html");
    assert.match(html, /id="view-memory"/, "缺少记忆视图");
    assert.match(html, /<script src="\.\/panel-memory\.js"><\/script>/, "缺少 panel-memory.js");
    const panel = read("apps/desktop/runtime/src/renderer/assistant.js");
    assert.match(panel, /\['memory', '记忆', 'pet\.memory'\]/, "宠物二级导航缺少「记忆」（应为可选能力）");
    const memPanel = read("apps/desktop/runtime/src/renderer/panel-memory.js");
    assert.match(memPanel, /companionMemory\("state"\)/, "记忆页没有走 IPC 读状态");
    assert.doesNotMatch(memPanel, /localStorage/, "记忆页不得在本地另存副本");
    const preload = read("apps/desktop/runtime/src/preload.js");
    assert.match(preload, /companionMemory: \(action, payload\) => ipcRenderer\.invoke\("companion:memory"/,
      "preload 没有暴露 companionMemory");
  });

  it("称呼联动：设置里的称呼是权威，聊天抽到的称呼会写回 identity", () => {
    const host = fs.readFileSync(path.join(RUNTIME, "assistant/host.js"), "utf8");
    assert.match(host, /onMemoryName: \(name\) =>/, "聊天抽到称呼后没有回写 identity");
    assert.match(host, /setIdentity\(\{ address: name \}\)/, "称呼回写没走 setIdentity");
    assert.match(host, /memory\.seedName\(addr, true\)/, "设置里的称呼没有同步进记忆");
    const model = fs.readFileSync(path.join(RUNTIME, "assistant/index.js"), "utf8");
    assert.match(model, /onName: ctx\.onMemoryName/, "AssistantService 没有把 onName 传给记忆");
  });

  it("AI 上下文同时拿到称呼设置与记忆摘要（两个字段都来自同一份真值）", () => {
    const { petContext } = require(path.join(RUNTIME, "assistant/context.js"));
    const assistant = {
      brief: () => ({ scene: "home", sceneLabel: "在家", sceneReason: "-", emotion: null, weather: null }),
      memory: { digest: () => "用户希望被称为「四哥」。" },
    };
    const packHost = {
      config: { petAddress: "哥哥～", petName: "小羯" },
      bundle: { pack: { manifest: { persona: { name: "小羯", address: "你" } } } },
    };
    const snap = petContext(assistant, packHost);
    assert.equal(snap.persona.address, "哥哥～", "称呼设置没有进 AI 上下文");
    assert.match(snap.memory, /四哥/, "记忆摘要没有进 AI 上下文");
  });

  itWithCompanionDlc("日常陪伴资料片在 work 场景也能自主（白天看不到 = 历史问题）", () => {
    const dlc = JSON.parse(read("extensions/companion-dlc/actions.json"));
    for (const a of dlc.actions) {
      assert.ok(a.autonomous === true, `${a.id} 不是自主动作`);
      assert.ok(Array.isArray(a.when && a.when.scene) && a.when.scene.includes("work"),
        `${a.id} 的 when.scene 不含 work，白天不会自己用`);
    }
  });

  it("记忆不进遥测：不上报原文/称呼", () => {
    const mem = fs.readFileSync(path.join(RUNTIME, "companion/memory.js"), "utf8");
    assert.doesNotMatch(mem, /require\(["'].*telemetry/, "记忆模块不应依赖遥测");
    assert.doesNotMatch(mem, /emitEvent|telemetryEmit/, "记忆模块不应发事件");
  });
});

describe("记忆 v2：约定、提议与工作日志的接线", () => {
  itWithBuiltinAI("约定进 ai-companion 稳定 system；记忆摘要仍走动态 sections", () => {
    const plugin = read("plugins/builtin/ai-companion/main.js");
    assert.match(plugin, /q\.agreements/, "AI 插件没有读取用户约定");
    assert.match(plugin, /用户约定（优先级高于记忆和现场信息/, "约定优先级没有写进 system");
    assert.match(plugin, /sections\.memory/, "记忆摘要应继续走动态 sections");
    const ctx = fs.readFileSync(path.join(RUNTIME, "assistant/context.js"), "utf8");
    assert.match(ctx, /agreements: \(typeof featureEnabled !== "function" \|\| featureEnabled\("pet\.memory"\)\)/);
  });

  it("模型只提议：工具只调用 memory.propose；确认在面板/IPC 路径", () => {
    // Wave 3：宠物/记忆工具装配拆到 ai/toolset.js；两者合起来仍是同一份工具接线。
    const session = fs.readFileSync(path.join(RUNTIME, "ai/session.js"), "utf8")
      + "\n" + fs.readFileSync(path.join(RUNTIME, "ai/toolset.js"), "utf8");
    assert.match(session, /bot_remember/);
    assert.match(session, /bot_add_rule/);
    assert.match(session, /memory\.propose\(/);
    assert.doesNotMatch(session, /memory\.addAgreement|memory\.add\(/, "模型工具不得直接写约定/事实");
    const ipc = fs.readFileSync(path.join(RUNTIME, "companion/ipc.js"), "utf8");
    assert.match(ipc, /memory\.resolveProposal\(/);
    assert.match(ipc, /memory\.addAgreement\(/);
    const chat = fs.readFileSync(path.join(RUNTIME, "chat/session.js"), "utf8");
    assert.match(chat, /getMemory, getWorklog/);
    const host = fs.readFileSync(path.join(RUNTIME, "ai/host.js"), "utf8");
    assert.match(host, /worklog\.recordTool/);
    const assistant = fs.readFileSync(path.join(RUNTIME, "assistant/index.js"), "utf8");
    assert.match(assistant, /createWorklog\(/);
  });
});
