"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRunJournal, normalizeRun } = require("../../src/bot/run-journal.js");

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-runs-"));
  const file = path.join(dir, "agent", "runs.json");
  const journal = createRunJournal({ file, log: () => {}, ...extra });
  return { dir, file, journal };
}

describe("运行回执：只收白名单字段", () => {
  it("prompt / args / content / key 等未知字段不会进记录", () => {
    const { journal, file } = setup();
    const r = journal.add({
      id: "r1", source: "chat", label: "对话", startedAt: 1000, finishedAt: 1500,
      status: "done", toolCalls: 2, approvalWaitMs: 30, provider: "ollama", model: "m",
      prompt: "SECRET-PROMPT", args: { url: "https://secret" }, content: "SECRET-CONTENT", key: "sk-secret",
    });
    assert.equal(r.prompt, undefined);
    assert.equal(r.args, undefined);
    const raw = fs.readFileSync(file, "utf8");
    assert.equal(raw.includes("SECRET"), false);
    assert.equal(r.toolCalls, 2);
  });

  it("来源和状态收敛；bad id 返回 null；duration / 未知字段安全", () => {
    const { journal } = setup();
    assert.equal(journal.add({ label: "no id" }), null);
    const r = journal.add({ id: "r2", source: "evil", status: "weird", startedAt: 10, finishedAt: 30 });
    assert.equal(r.source, "chat");
    assert.equal(r.status, "failed");
    assert.equal(r.durationMs, 20);
    assert.equal(typeof normalizeRun({ id: "x", prompt: "SECRET" }).prompt, "undefined");
  });

  it("capabilitySearch 只记调用数、命中数和已装载 capability id，不记查询原文", () => {
    const { journal, file } = setup();
    const longId = "plugin." + "p".repeat(38) + "." + "c".repeat(40);
    const r = journal.add({
      id: "r-search", source: "chat", status: "done",
      capabilitySearch: { calls: 2, hits: 3, loaded: ["pet.action", "pet.story", longId], query: "SECRET-QUERY" },
    });
    assert.deepEqual(r.capabilitySearch, { calls: 2, hits: 3, loaded: ["pet.action", "pet.story", longId] });
    assert.equal(fs.readFileSync(file, "utf8").includes("SECRET-QUERY"), false);
  });
});

describe("运行回执：落盘与清理", () => {
  it("最新在前；200 条上限截掉最旧；clear 只清 runs.json", () => {
    const { journal, file } = setup();
    for (let i = 1; i <= 203; i += 1) {
      journal.add({ id: `r${i}`, source: "routine", label: `例程 ${i}`, startedAt: i, finishedAt: i + 1, status: "done" });
    }
    const list = journal.list(5);
    assert.deepEqual(list.map((r) => r.id), ["r203", "r202", "r201", "r200", "r199"]);
    assert.equal(journal._count(), 200);
    assert.equal(journal.clear(), true);
    assert.equal(journal.list(5).length, 0);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).runs.length, 0);
  });

  it("损坏文件回退为空并继续写，不抛异常", () => {
    const { dir, file, journal } = setup();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{bad json", "utf8");
    const again = createRunJournal({ file, log: () => {} });
    assert.deepEqual(again.list(5), []);
    assert.ok(again.add({ id: "r-after", source: "chat", status: "done" }));
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).runs[0].id, "r-after");
  });

  it("maxBytes 会截掉最旧记录", () => {
    const { journal } = setup({ maxBytes: 1500 });
    for (let i = 0; i < 30; i += 1) {
      journal.add({ id: `r${i}`, source: "chat", label: "x".repeat(80), source2: undefined, status: "done", toolCalls: i, approvalWaitMs: i });
    }
    assert.ok(journal._count() < 30);
    assert.ok(journal.list(1)[0].id === "r29");
  });
});

describe("F4/B4 回执扩展：usage / 上下文清单 / 插话", () => {
  it("usage 归一累计并截断；缺省不写假 0；provider 费用与估算费用区分", () => {
    const { journal } = setup();
    const r = journal.add({
      id: "r-usage", source: "chat", status: "done",
      usage: { input: 100, output: 20, cacheRead: 10, cacheWrite: 2, totalTokens: 132,
        cost: { total: 0.0042, totalFromProvider: false } },
    });
    assert.deepEqual(r.usage, { inputTokens: 100, outputTokens: 20, totalTokens: 132,
      cacheReadTokens: 10, cacheWriteTokens: 2, costUsd: 0.0042, costEstimated: true });
    const r2 = journal.add({ id: "r-usage2", source: "chat", status: "done",
      usage: { input: 1, output: 2, cost: { total: 0.01, totalFromProvider: true } } });
    assert.equal(r2.usage.costUsd, 0.01);
    assert.equal(r2.usage.costEstimated, undefined);
    const r3 = journal.add({ id: "r-none", source: "chat", status: "done" });
    assert.equal(r3.usage, undefined);
    assert.equal(journal.add({ id: "r-bad", usage: { cost: { total: 1 } } }).usage, undefined);
  });

  it("上下文清单只留 section 名/长度、记忆 id、文件；未知字段与正文被丢弃", () => {
    const { journal, file } = setup();
    const r = journal.add({
      id: "r-ctx", source: "chat", status: "done",
      context: {
        sections: [{ key: "memory", chars: 12 }, { key: "presence", chars: 8 }, { key: "x".repeat(50), chars: 1 }, { bad: 1 }],
        memory: { facts: ["f1", "f2"], agreements: ["a1"], topics: ["咖啡"], digest: true, text: "SECRET-FACT" },
        files: [{ kind: "workspace", path: "notes/a.md" }, { kind: "folder", name: "docs", path: "a.txt" },
          { kind: "image", name: "p.png", data: "SECRET-IMG" }, { kind: "workspace", prompt: "SECRET" }],
        prompt: "SECRET-PROMPT",
      },
    });
    assert.deepEqual(r.context.sections, [{ key: "memory", chars: 12 }, { key: "presence", chars: 8 }, { key: "x".repeat(32), chars: 1 }]);
    assert.deepEqual(r.context.memory, { facts: ["f1", "f2"], agreements: ["a1"], topics: ["咖啡"], digest: true });
    assert.deepEqual(r.context.files[0], { kind: "workspace", path: "notes/a.md" });
    assert.deepEqual(r.context.files[1], { kind: "folder", name: "docs", path: "a.txt" });
    assert.deepEqual(r.context.files[2], { kind: "image", name: "p.png" });
    const raw = fs.readFileSync(file, "utf8");
    assert.equal(raw.includes("SECRET"), false);
    assert.equal(raw.includes("prompt"), false);
    // steered 计数
    const s = journal.add({ id: "r-steer", source: "chat", status: "done", steered: 2 });
    assert.equal(s.steered, 2);
    assert.equal(journal.add({ id: "r-side", source: "chat", status: "done" }).steered, undefined);
    assert.equal(journal.add({ id: "r-q", source: "chat", status: "done", queuedMs: 1234 }).queuedMs, 1234);
  });
});
