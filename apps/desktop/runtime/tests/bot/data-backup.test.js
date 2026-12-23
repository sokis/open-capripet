"use strict";
// data-backup.test.js — Wave 3 F5：数据域注册表、导出/导入、sha256 校验、导入前整包校验、按域清理。
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const b = require("../../src/bot/data-backup.js");

const FIXED_NOW = Date.UTC(2026, 11, 18, 3, 4, 5); // 2026-12-18T03:04:05.000Z
const FIXED_ISO = "2026-12-18T03:04:05.000Z";
const EXPECTED_IDS = [
  "memory", "routines", "skills", "worklog", "runs", "automation",
  "toolPolicy", "folders", "notes", "assistantEvents", "assistantRules", "ai",
];
const CLEARABLE = ["memory", "skills", "worklog", "runs", "automation", "toolPolicy", "folders", "notes"];
const NON_CLEARABLE = ["routines", "assistantEvents", "assistantRules", "ai"];
const FILES = {
  memory: "companion/memory.json",
  routines: "agent/routines.json",
  skills: "agent/skills.json",
  worklog: "agent/worklog.jsonl",
  runs: "agent/runs.json",
  automation: "agent/automation.json",
  toolPolicy: "agent/tool-policy.json",
  folders: "agent/user-folders.json",
  notes: "assistant/notes.json",
  assistantEvents: "assistant/events.json",
  assistantRules: "assistant/rules.json",
  ai: "agent/ai.json",
};
const COUNTS = {
  memory: 4, routines: 1, skills: 1, worklog: 2, runs: 2, automation: 1,
  toolPolicy: 1, folders: 1, notes: 1, assistantEvents: 2, assistantRules: 1, ai: 1,
};

describe("F5 数据备份：注册表 / 导出 / 校验 / 导入 / 按域清理", () => {
  const tmpDirs = [];
  after(() => {
    for (const dir of tmpDirs) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  // ---------- 夹具与小工具 ----------
  const WORKLOG_ENTRIES = [
    { at: FIXED_NOW, day: "2026-12-18", tool: "bot_remember", label: "记住了一件事", ok: true, decision: "accepted", ms: 12, runId: "run-1" },
    { at: FIXED_NOW + 1000, day: "2026-12-18", tool: "open_url", label: "打开链接", ok: false, decision: "denied", risk: "medium" },
  ];
  const WORKLOG_TEXT = `${WORKLOG_ENTRIES.map((e) => JSON.stringify(e)).join("\n")}\n`;

  const FIXTURE_JSON = {
    "companion/memory.json": {
      version: 3,
      profile: { name: "小羯" },
      facts: [{ id: "f1", text: "用户喜欢雨天", source: "user", at: FIXED_NOW, verifiedAt: FIXED_NOW }],
      agreements: [{ id: "a1", text: "晚上十点后别打扰", at: FIXED_NOW }],
      proposals: [{ id: "p1", text: "周末提醒浇花", at: FIXED_NOW }],
      recent: [{ day: "2026-12-18", topics: ["工作"] }],
      threads: [{ id: "t1", text: "问问面试结果", status: "open", source: "manual", createdAt: FIXED_NOW, updatedAt: FIXED_NOW, followUpAt: FIXED_NOW + 86400000, lastFollowUpAt: 0, closedAt: 0 }],
      attention: { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 },
      meta: { lastGreetDay: "2026-12-18" },
      updatedAt: FIXED_NOW,
    },
    "agent/routines.json": { version: 1, routines: [{ id: "r1", name: "晨间简报", enabled: false }] },
    "agent/skills.json": { version: 1, skills: [{ id: "s1", name: "要点总结", instructions: "把要点列成三条", tools: [] }] },
    "agent/runs.json": {
      version: 1,
      runs: [
        { id: "run-1", source: "chat", label: "聊天", status: "done", durationMs: 1200, toolCalls: 2 },
        { id: "run-2", source: "routine", label: "例程", status: "failed", durationMs: 300, toolCalls: 0 },
      ],
    },
    "agent/automation.json": { version: 1, seen: [{ key: "webhook:abc", expiresAt: FIXED_NOW + 60000 }] },
    "agent/tool-policy.json": {
      version: 2,
      rules: [{ id: "p1", tool: "open_url", originKey: "chat", match: "example.com", expiresAt: FIXED_NOW + 600000, maxUses: 1, usedCount: 0 }],
    },
    "agent/user-folders.json": { version: 1, folders: [{ id: "u1", path: "/Users/me/Documents", label: "资料" }] },
    "assistant/notes.json": { version: 1, notes: [{ id: "n1", text: "随手记一条", at: FIXED_NOW, doneAt: 0 }] },
    "assistant/events.json": [
      { id: "e1", at: FIXED_NOW, kind: "reminder" },
      { id: "e2", at: FIXED_NOW + 5000, kind: "task" },
    ],
    "assistant/rules.json": {
      version: 1,
      rules: [{ id: "u1", title: "喝水", at: "09:00", everyMin: null, days: [], scene: "*", priority: "normal", actions: ["done"], pet: null, createdAt: FIXED_NOW }],
    },
    "agent/ai.json": {
      version: 2, provider: "deepseek", model: "deepseek-chat", baseUrl: "https://api.deepseek.com",
      thinkingLevel: "off", timeoutMs: 60000, runTimeoutMs: 600000, agentEndpoint: "",
      cloudConsent: {}, features: { tools: true, images: false },
    },
  };

  function mkTmp(prefix = "data-backup-") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function sha256(text) { return crypto.createHash("sha256").update(text, "utf8").digest("hex"); }
  function fileIn(root, rel) { return path.join(root, ...rel.split("/")); }
  function writeText(root, rel, text) {
    const file = fileIn(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
    return file;
  }
  function writeJson(root, rel, value) { return writeText(root, rel, `${JSON.stringify(value, null, 2)}\n`); }
  function readText(root, rel) { return fs.readFileSync(fileIn(root, rel), "utf8"); }
  function readJson(root, rel) { return JSON.parse(readText(root, rel)); }

  function listFiles(root) {
    const out = [];
    const walk = (dir, rel) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(dir, e.name), r);
        else out.push(r);
      }
    };
    walk(root, "");
    return out.sort();
  }
  function snapshotTree(root) {
    const snap = {};
    for (const rel of listFiles(root)) snap[rel] = fs.readFileSync(fileIn(root, rel)).toString("base64");
    return snap;
  }
  function tmpLeftovers(root) { return listFiles(root).filter((rel) => rel.includes(".tmp-")); }

  function seedFixture(root) {
    for (const [rel, value] of Object.entries(FIXTURE_JSON)) writeJson(root, rel, value);
    writeText(root, FILES.worklog, WORKLOG_TEXT);
  }
  function fixtureData(id) { return id === "worklog" ? clone(WORKLOG_ENTRIES) : clone(FIXTURE_JSON[FILES[id]]); }

  function exportFixture() {
    const src = mkTmp();
    seedFixture(src);
    const res = b.exportData({ userData: src, now: FIXED_NOW, appVersion: "1.2.3" });
    assert.equal(res.ok, true, `fixture 导出应成功：${res.message || ""}`);
    return { src, bundle: res.bundle, warnings: res.warnings };
  }
  function fixtureBundle() { return exportFixture().bundle; }

  function mkEntry(id, data, overrides) {
    const encoding = id === "worklog" ? "jsonl" : "json";
    return { schema: id, version: 1, encoding, data, sha256: sha256(JSON.stringify(data)), ...(overrides || {}) };
  }
  function rehash(bundle, id) {
    bundle.domains[id].sha256 = sha256(JSON.stringify(bundle.domains[id].data));
    return bundle;
  }

  // 各类外泄诱饵：credentials / jobs / 会话原文 / 聊天镜像 / 旧聊天。
  const EXCLUDED_JSON = {
    "agent/credentials.json": { version: 1, apiKeyEncrypted: "ENC_SENTINEL", token: "CRED_TOKEN_SENTINEL" },
    "agent/jobs.json": { version: 1, jobs: [{ id: "j1", prompt: "JOBS_PROMPT_SENTINEL", result: { text: "JOBS_TEXT_SENTINEL" } }] },
    "chat-history.json": [{ role: "user", text: "CHAT_HISTORY_SENTINEL" }],
    "agent/session.json": { messages: [{ role: "user", text: "SESSION_SENTINEL" }] },
    "agent/session-summary.json": { summary: "SESSION_SUMMARY_SENTINEL" },
    "agent/routines/job-1.session.json": { messages: [{ role: "assistant", text: "ROUTINE_SESSION_SENTINEL" }] },
  };

  // ---------- 注册表 ----------
  it("listDomains：12 个数据域、顺序/版本/可清理标记稳定，返回的是拷贝", () => {
    const list = b.listDomains();
    assert.deepEqual(list.map((d) => d.id), EXPECTED_IDS);
    for (const item of list) {
      assert.deepEqual(Object.keys(item).sort(), ["clearable", "encoding", "exportable", "id", "label", "version"]);
      assert.equal(typeof item.label, "string");
      assert.ok(item.label.length > 0);
      assert.equal(item.exportable, true);
      assert.equal(item.encoding, item.id === "worklog" ? "jsonl" : "json");
      assert.equal(item.clearable, CLEARABLE.includes(item.id), `${item.id} clearable`);
    }
    assert.deepEqual(list.filter((d) => d.clearable).map((d) => d.id), CLEARABLE);
    assert.deepEqual(list.filter((d) => !d.clearable).map((d) => d.id), NON_CLEARABLE);
    assert.equal(list.find((d) => d.id === "memory").version, 3);
    assert.equal(list.find((d) => d.id === "toolPolicy").version, 2);
    assert.equal(list.find((d) => d.id === "ai").version, 2);
    assert.equal(list.find((d) => d.id === "runs").version, 1);
    for (const id of EXPECTED_IDS) {
      assert.equal(b.DOMAINS.find((d) => d.id === id).relativeFile, FILES[id], `${id} 相对路径`);
    }
    assert.equal(b.FORMAT, "xiaojie-agent-backup");
    assert.equal(b.FORMAT_VERSION, 1);
    assert.equal(b.MAX_EXPORT_BYTES, 8 * 1024 * 1024);

    // 调用方改返回值不能污染下一次结果 / 注册表。
    list[0].label = "被改了";
    list.pop();
    const again = b.listDomains();
    assert.equal(again.length, EXPECTED_IDS.length);
    assert.equal(again[0].label, "记忆与约定");
    assert.notEqual(again[0], list[0]);

    // jobs / chatHistory / credentials 等不是数据域，也不在 listDomains。
    for (const id of ["jobs", "chatHistory", "credentials", "chat", "routineSessions"]) {
      assert.equal(list.some((d) => d.id === id), false, `${id} 不应出现在 listDomains`);
    }
    // EXCLUDED 只做说明且不可导出 / 不可清理。
    const excluded = b.EXCLUDED;
    for (const e of excluded) {
      assert.equal(e.exportable, false);
      assert.equal(e.clearable, false);
      assert.ok(e.label && e.file && e.reason);
    }
    assert.ok(excluded.some((e) => e.id === "jobs"));
    assert.ok(excluded.some((e) => e.id === "credentials"));
    assert.ok(excluded.some((e) => e.id === "chatHistory"));
    assert.ok(excluded.some((e) => e.id === "chat"));
  });

  // ---------- domainState ----------
  it("domainState：缺失按 0 计、存在给 bytes/count、excluded 单列且只读", () => {
    const fresh = path.join(mkTmp(), "not-created-yet");
    const empty = b.domainState({ userData: fresh, now: FIXED_NOW });
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.domains.map((d) => d.id), EXPECTED_IDS);
    for (const d of empty.domains) {
      assert.equal(d.exists, false);
      assert.equal(d.bytes, 0);
      assert.equal(d.count, 0);
      assert.equal(d.error, undefined);
    }
    assert.equal(fs.existsSync(fresh), false, "domainState 只读，不创建目录");
    const excludedIds = empty.excluded.map((e) => e.id);
    for (const id of ["credentials", "jobs", "chatHistory", "chat", "routineSessions"]) assert.ok(excludedIds.includes(id));
    assert.equal(empty.domains.some((d) => excludedIds.includes(d.id)), false, "excluded 不混进 domains");
    for (const e of empty.excluded) assert.equal(e.exportable, false);

    const dir = mkTmp();
    seedFixture(dir);
    const state = b.domainState({ userData: dir, now: FIXED_NOW });
    assert.equal(state.ok, true);
    assert.equal(state.domains.length, EXPECTED_IDS.length);
    for (const d of state.domains) {
      assert.equal(d.label, b.listDomains().find((x) => x.id === d.id).label);
      assert.equal(d.exists, true, `${d.id} exists`);
      assert.equal(d.count, COUNTS[d.id], `${d.id} count`);
      assert.equal(d.bytes, fs.statSync(fileIn(dir, FILES[d.id])).size, `${d.id} bytes`);
      assert.equal(d.error, undefined, `${d.id} 无 error`);
    }
    assert.equal(state.domains.find((d) => d.id === "memory").count, 4, "memory = facts + agreements + proposals + threads");
    // domainState 条目只带约定的 8 个字段（不含 relativeFile / encoding / empty）。
    for (const d of state.domains) {
      assert.deepEqual(Object.keys(d).sort(), ["bytes", "clearable", "count", "exists", "exportable", "id", "label", "version"]);
    }

    // 坏 JSON / 坏 JSONL 行不拖垮整个状态：exists 仍 true，并带 error。
    fs.writeFileSync(fileIn(dir, FILES.runs), "{ bad json", "utf8");
    writeText(dir, FILES.worklog, `${JSON.stringify(WORKLOG_ENTRIES[0])}\nnot-json\n${JSON.stringify(WORKLOG_ENTRIES[1])}\n`);
    const broken = b.domainState({ userData: dir });
    assert.equal(broken.ok, true);
    const runs = broken.domains.find((d) => d.id === "runs");
    assert.equal(runs.exists, true);
    assert.equal(runs.count, 0);
    assert.equal(runs.error, "E_BAD_DATA");
    assert.ok(runs.bytes > 0);
    const worklog = broken.domains.find((d) => d.id === "worklog");
    assert.equal(worklog.exists, true);
    assert.equal(worklog.count, 2, "坏行跳过，仍数可读的两条");
    assert.equal(worklog.error, "E_BAD_DATA");

    assert.equal(b.domainState({}).ok, false);
    assert.equal(b.domainState(null).error, "E_BAD_USERDATA");
  });

  // ---------- 导出 ----------
  it("exportData：缺失省略、已存在（包括空数组）纳入、元信息与 sha256 正确", () => {
    const bare = mkTmp();
    const empty = b.exportData({ userData: bare, now: FIXED_NOW, appVersion: "2.3.4" });
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.warnings, []);
    assert.deepEqual(empty.bundle, {
      kind: "xiaojie-agent-backup", formatVersion: 1, exportedAt: FIXED_ISO, appVersion: "2.3.4", domains: {},
    });
    assert.equal(b.validateBundle(empty.bundle).ok, true);
    assert.deepEqual(b.validateBundle(empty.bundle).domains, []);

    // userData 不存在：没有文件可导出，仍是一个合法的空备份。
    const nonexistent = b.exportData({ userData: path.join(mkTmp(), "absent"), now: FIXED_NOW });
    assert.equal(nonexistent.ok, true);
    assert.deepEqual(nonexistent.bundle.domains, {});
    assert.equal(nonexistent.bundle.appVersion, "");

    const { src, bundle, warnings } = exportFixture();
    assert.deepEqual(warnings, []);
    assert.equal(bundle.kind, b.FORMAT);
    assert.equal(bundle.formatVersion, 1);
    assert.equal(bundle.exportedAt, FIXED_ISO);
    assert.equal(bundle.appVersion, "1.2.3");
    assert.deepEqual(Object.keys(bundle.domains), EXPECTED_IDS, "全部存在时按注册表顺序全部纳入");
    for (const id of EXPECTED_IDS) {
      const entry = bundle.domains[id];
      const meta = b.listDomains().find((d) => d.id === id);
      assert.deepEqual(Object.keys(entry).sort(), ["data", "encoding", "schema", "sha256", "version"]);
      assert.equal(entry.schema, id);
      assert.equal(entry.version, meta.version);
      assert.equal(entry.encoding, meta.encoding);
      assert.equal(entry.data === undefined, false);
      assert.equal(entry.sha256, sha256(JSON.stringify(entry.data)), `${id} sha256 = JSON.stringify(data)`);
      assert.deepEqual(entry.data, fixtureData(id), `${id} 导出数据`);
      assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    }
    assert.equal(bundle.domains.worklog.encoding, "jsonl");
    assert.ok(Array.isArray(bundle.domains.worklog.data));

    // 「存在但为空」照常纳入（与缺失省略不同）：只放一个空的 events 数组。
    const onlyEmpty = mkTmp();
    writeText(onlyEmpty, FILES.assistantEvents, "[]\n");
    const res = b.exportData({ userData: onlyEmpty, now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.deepEqual(Object.keys(res.bundle.domains), ["assistantEvents"]);
    assert.deepEqual(res.bundle.domains.assistantEvents.data, []);

    // 缺文件 + 有文件混合：结果只含确实存在的域。
    const mixed = mkTmp();
    writeJson(mixed, FILES.runs, FIXTURE_JSON[FILES.runs]);
    writeJson(mixed, FILES.notes, FIXTURE_JSON[FILES.notes]);
    const mixedRes = b.exportData({ userData: mixed, now: FIXED_NOW });
    assert.equal(mixedRes.ok, true);
    assert.deepEqual(Object.keys(mixedRes.bundle.domains), ["runs", "notes"]);

    // 导出不修改源文件。
    const dir2 = mkTmp();
    seedFixture(dir2);
    const before = snapshotTree(dir2);
    assert.equal(b.exportData({ userData: dir2, now: FIXED_NOW }).ok, true);
    assert.deepEqual(snapshotTree(dir2), before);

    // 参数缺失不抛异常。
    assert.equal(b.exportData({}).error, "E_BAD_USERDATA");
    assert.equal(b.exportData().error, "E_BAD_USERDATA");
    assert.equal(b.exportData(null).error, "E_BAD_USERDATA");
  });

  it("导出不含凭据 / 任务历史 / 聊天镜像 / 会话原文（哨兵串一个都不出现）", () => {
    const dir = mkTmp();
    seedFixture(dir);
    for (const [rel, value] of Object.entries(EXCLUDED_JSON)) writeJson(dir, rel, value);
    const before = snapshotTree(dir);

    const res = b.exportData({ userData: dir, now: FIXED_NOW, appVersion: "1.2.3" });
    assert.equal(res.ok, true);
    assert.deepEqual(Object.keys(res.bundle.domains), EXPECTED_IDS, "12 个白名单域，不含任何排除域");
    const text = b.serializeBundle(res.bundle);
    assert.equal(text.includes("SENTINEL"), false, "凭据 / 原文 / 任务内容不得出现在备份里");
    for (const id of ["jobs", "chatHistory", "credentials", "chat", "routineSessions"]) {
      assert.equal(id in res.bundle.domains, false, `${id} 不应在 domains`);
    }
    // 导出只读：排除的文件保持原样。
    assert.deepEqual(snapshotTree(dir), before);
    // 备份文本里也不应出现这些文件路径。
    for (const rel of Object.keys(EXCLUDED_JSON)) assert.equal(text.includes(rel), false, `不应出现 ${rel}`);
  });

  it("导出递归剥离疑似密钥字段（精确键名），不误伤 tokenCount / monkey / apiKeys", () => {
    const dir = mkTmp();
    seedFixture(dir);
    const memory = clone(FIXTURE_JSON[FILES.memory]);
    const secretKeys = [
      "apiKey", "api_key", "apiKeyEncrypted", "secret", "token", "webhookToken",
      "password", "authorization", "credential", "credentials", "API_KEY", "Token",
    ];
    for (const key of secretKeys) memory.profile[key] = `SENTINEL_profile_${key}`;
    memory.profile.tokenCount = 2;
    memory.profile.monkey = "keep-monkey";
    memory.profile.apiKeys = ["keep-apiKeys"];
    memory.facts[0].nested = { token: "SENTINEL_fact_token", password: "SENTINEL_fact_password", keep: "keep-nested" };
    memory.agreements[0].items = [{ secret: "SENTINEL_item_secret", label: "keep-array" }];
    writeJson(dir, FILES.memory, memory);
    const notes = clone(FIXTURE_JSON[FILES.notes]);
    notes.notes[0].secret = "SENTINEL_note_secret";
    writeJson(dir, FILES.notes, notes);
    const originalMemoryText = readText(dir, FILES.memory);

    const res = b.exportData({ userData: dir, now: FIXED_NOW });
    assert.equal(res.ok, true);
    const out = res.bundle.domains.memory.data;
    for (const key of secretKeys) {
      assert.equal(Object.prototype.hasOwnProperty.call(out.profile, key), false, `profile.${key} 应被剥离`);
    }
    assert.equal(out.profile.name, "小羯");
    assert.equal(out.profile.tokenCount, 2);
    assert.equal(out.profile.monkey, "keep-monkey");
    assert.deepEqual(out.profile.apiKeys, ["keep-apiKeys"]);
    assert.equal(out.facts[0].text, "用户喜欢雨天");
    assert.equal(out.facts[0].nested.keep, "keep-nested");
    assert.equal(Object.prototype.hasOwnProperty.call(out.facts[0].nested, "token"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(out.facts[0].nested, "password"), false);
    assert.equal(out.agreements[0].items[0].label, "keep-array");
    assert.equal(Object.prototype.hasOwnProperty.call(out.agreements[0].items[0], "secret"), false);
    assert.deepEqual(res.bundle.domains.notes.data.notes, [{ id: "n1", text: "随手记一条", at: FIXED_NOW, doneAt: 0 }]);

    const text = b.serializeBundle(res.bundle);
    assert.equal(text.includes("SENTINEL"), false, "被剥离字段的值绝不能进备份");
    assert.equal(text.includes("keep-monkey"), true);

    // 提示只给字段路径与数量，不泄露值（memory 与 notes 各一条）。
    assert.equal(res.warnings.length, 2);
    const memoryWarning = res.warnings.find((w) => w.includes("记忆与约定"));
    assert.ok(memoryWarning, "应有 memory 的剥离提示");
    assert.match(memoryWarning, /已忽略 \d+ 个疑似密钥字段/);
    assert.ok(memoryWarning.includes("memory.profile.apiKey"));
    assert.ok(res.warnings.some((w) => w.includes("随手记")));
    for (const w of res.warnings) assert.equal(w.includes("SENTINEL"), false);
    // 剥离后的数据重新计算校验和，validate 可通过。
    assert.equal(res.bundle.domains.memory.sha256, sha256(JSON.stringify(out)));
    assert.equal(b.validateBundle(res.bundle).ok, true);
    // 导出不改源文件（源里仍有敏感字段）。
    assert.equal(readText(dir, FILES.memory), originalMemoryText);
    assert.equal(JSON.parse(originalMemoryText).profile.apiKey, "SENTINEL_profile_apiKey");

    // 剥完再导入：落盘同样是干净的。
    const dst = mkTmp();
    const imported = b.importData(res.bundle, { userData: dst, now: FIXED_NOW });
    assert.equal(imported.ok, true);
    assert.deepEqual(imported.warnings, []);
    const written = readText(dst, FILES.memory);
    assert.equal(written.includes("SENTINEL"), false);
    assert.deepEqual(JSON.parse(written), out);
  });

  it("serializeBundle：两格缩进、结尾换行、可回读；非对象入参抛 TypeError", () => {
    const { bundle } = exportFixture();
    const text = b.serializeBundle(bundle);
    assert.equal(text, `${JSON.stringify(bundle, null, 2)}\n`);
    assert.ok(text.startsWith('{\n  "kind": "xiaojie-agent-backup",'));
    assert.ok(text.endsWith("\n"));
    assert.ok(text.includes('\n  "domains": {'));
    assert.deepEqual(JSON.parse(text), bundle);
    assert.throws(() => b.serializeBundle(null), TypeError);
    assert.throws(() => b.serializeBundle([]), TypeError);
    assert.throws(() => b.serializeBundle(undefined), TypeError);
  });

  // ---------- 校验 ----------
  it("validateBundle：对象 / 文本 / Buffer 都接受；旧域版本通过并告警；不改入参", () => {
    const base = fixtureBundle();
    const text = b.serializeBundle(base);
    const before = clone(base);

    const fromText = b.validateBundle(text);
    assert.equal(fromText.ok, true);
    assert.deepEqual(fromText.domains, EXPECTED_IDS);
    assert.deepEqual(fromText.warnings, []);
    assert.deepEqual(fromText.bundle, base);

    const fromObj = b.validateBundle(base);
    assert.equal(fromObj.ok, true);
    assert.equal(fromObj.bundle, base, "对象输入原样返回（不克隆、不修改）");
    assert.deepEqual(base, before);

    const fromBuf = b.validateBundle(Buffer.from(text, "utf8"));
    assert.equal(fromBuf.ok, true);
    assert.deepEqual(fromBuf.bundle, base);

    // 旧的数据域版本（memory v1 < 支持 v2）接受并提示，由运行时迁移。
    const old = clone(base);
    old.domains.memory.version = 1;
    const oldRes = b.validateBundle(old);
    assert.equal(oldRes.ok, true);
    assert.equal(oldRes.domains.includes("memory"), true);
    assert.equal(oldRes.warnings.length, 1);
    assert.match(oldRes.warnings[0], /旧版数据 v1/);
    assert.ok(oldRes.warnings[0].includes("记忆与约定"));
    // 旧版本也能导入，且导入结果携带同一条提示。
    const dstOld = mkTmp();
    const oldImport = b.importData(old, { userData: dstOld, now: FIXED_NOW });
    assert.equal(oldImport.ok, true);
    assert.equal(oldImport.warnings.length, 1);
    assert.match(oldImport.warnings[0], /旧版数据 v1/);
    assert.deepEqual(readJson(dstOld, FILES.memory), base.domains.memory.data, "数据按原样写入，交给运行时迁移");

    // 大写 sha256 也认（lowercase 比较）。
    const upper = clone(base);
    upper.domains.runs.sha256 = upper.domains.runs.sha256.toUpperCase();
    assert.equal(b.validateBundle(upper).ok, true);

    // 域顺序打乱仍接受，返回的 domains 固定为注册表顺序。
    const reordered = clone(base);
    reordered.domains = Object.fromEntries(Object.entries(reordered.domains).reverse());
    const reorderedRes = b.validateBundle(reordered);
    assert.equal(reorderedRes.ok, true);
    assert.deepEqual(reorderedRes.domains, EXPECTED_IDS);

    // exportedAt 不合法只告警不拒绝；空 domains 合法。
    const noTime = clone(base);
    delete noTime.exportedAt;
    const noTimeRes = b.validateBundle(noTime);
    assert.equal(noTimeRes.ok, true);
    assert.equal(noTimeRes.warnings.length, 1);
    assert.match(noTimeRes.warnings[0], /exportedAt/);
    const emptyDoms = clone(base);
    emptyDoms.domains = {};
    assert.deepEqual(b.validateBundle(emptyDoms), { ok: true, bundle: emptyDoms, domains: [], warnings: [] });
  });

  it("validateBundle：格式 / 版本 / 未知域 / 排除域 / schema / 形状 / 校验和逐项拒绝", () => {
    const base = fixtureBundle();
    const expectBad = (mutate, code, label) => {
      const bundle = clone(base);
      mutate(bundle);
      const res = b.validateBundle(bundle);
      assert.equal(res.ok, false, `${label}: 应拒绝`);
      assert.equal(res.error, code, `${label}: ${res.message || ""}`);
      assert.equal(typeof res.message, "string");
      assert.ok(res.message.length > 0);
      return res;
    };

    // 顶层
    for (const [input, label] of [["", "空串"], ["   ", "空白串"], ["not json", "非 JSON"], ["[]", "顶层数组"], ["null", "顶层 null"]]) {
      assert.equal(b.validateBundle(input).ok, false, label);
      assert.equal(b.validateBundle(input).error, "E_BAD_BUNDLE", label);
    }
    for (const input of [123, null, undefined, true, []]) {
      assert.equal(b.validateBundle(input).error, "E_BAD_BUNDLE", `非法输入 ${String(input)}`);
    }
    expectBad((x) => { x.kind = "other-backup"; }, "E_BAD_FORMAT", "kind 不对");
    expectBad((x) => { delete x.kind; }, "E_BAD_FORMAT", "缺 kind");

    for (const [value, label] of [[2, "更新 formatVersion"], [99, "更新 formatVersion"], [0, "0"], [-1, "负数"], ["1", "字符串"], [1.5, "小数"], [undefined, "缺失"]]) {
      expectBad((x) => { x.formatVersion = value; }, "E_UNSUPPORTED_VERSION", label);
    }
    expectBad((x) => { delete x.domains; }, "E_BAD_BUNDLE", "缺 domains");
    expectBad((x) => { x.domains = []; }, "E_BAD_BUNDLE", "domains 数组");
    expectBad((x) => { x.domains = null; }, "E_BAD_BUNDLE", "domains null");

    // 未知 / 排除域
    const unknown = expectBad((x) => { x.domains.evil = mkEntry("evil", {}); }, "E_UNKNOWN_DOMAIN", "未知数据域");
    assert.equal(unknown.details[0].domain, "evil");
    assert.equal(unknown.details[0].error, "E_UNKNOWN_DOMAIN");
    expectBad((x) => { x.domains["../escape"] = mkEntry("../escape", {}); }, "E_UNKNOWN_DOMAIN", "路径样式的域 id");
    expectBad((x) => { x.domains.jobs = mkEntry("jobs", { version: 1, jobs: [] }); }, "E_NOT_EXPORTABLE", "jobs 不可导出");
    expectBad((x) => { x.domains.credentials = mkEntry("credentials", { apiKeyEncrypted: "x" }); }, "E_NOT_EXPORTABLE", "credentials 不可导出");
    expectBad((x) => { x.domains.chatHistory = mkEntry("chatHistory", []); }, "E_NOT_EXPORTABLE", "chatHistory 不可导出");
    expectBad((x) => { x.domains.session = mkEntry("session", {}); }, "E_UNKNOWN_DOMAIN", "session 不在注册表");

    // 数据域版本：高于支持版本拒绝
    expectBad((x) => { x.domains.runs.version = 2; }, "E_DOMAIN_VERSION", "runs v2 > v1");
    expectBad((x) => { x.domains.memory.version = 4; }, "E_DOMAIN_VERSION", "memory v4 > v3");
    expectBad((x) => { x.domains.toolPolicy.version = 3; }, "E_DOMAIN_VERSION", "toolPolicy v3 > v2");
    expectBad((x) => { x.domains.runs.version = 0; }, "E_BAD_DATA", "version 0");
    expectBad((x) => { x.domains.runs.version = 1.5; }, "E_BAD_DATA", "version 小数");
    expectBad((x) => { x.domains.runs.version = "1"; }, "E_BAD_DATA", "version 字符串");
    expectBad((x) => { x.domains.runs.version = null; }, "E_BAD_DATA", "version null");

    // 条目元信息 / 形状
    expectBad((x) => { x.domains.runs = null; }, "E_BAD_DATA", "条目为 null");
    expectBad((x) => { x.domains.runs.schema = "skills"; }, "E_BAD_DATA", "schema 不一致");
    expectBad((x) => { delete x.domains.runs.schema; }, "E_BAD_DATA", "缺 schema");
    expectBad((x) => { x.domains.runs.encoding = "jsonl"; }, "E_BAD_DATA", "encoding 不一致");
    expectBad((x) => { x.domains.worklog.encoding = "json"; }, "E_BAD_DATA", "worklog encoding 不一致");
    expectBad((x) => { delete x.domains.runs.data; }, "E_BAD_DATA", "缺 data");
    expectBad((x) => { x.domains.runs.data = []; rehash(x, "runs"); }, "E_BAD_DATA", "runs 数据应为对象");
    expectBad((x) => { x.domains.runs.data = null; rehash(x, "runs"); }, "E_BAD_DATA", "runs data null");
    expectBad((x) => { x.domains.memory.data = []; rehash(x, "memory"); }, "E_BAD_DATA", "memory 数据应为对象");
    expectBad((x) => { x.domains.assistantEvents.data = { events: [] }; rehash(x, "assistantEvents"); }, "E_BAD_DATA", "events 应为数组");
    expectBad((x) => { x.domains.worklog.data = "not-array"; rehash(x, "worklog"); }, "E_BAD_DATA", "worklog 应为数组");
    expectBad((x) => { x.domains.worklog.data = [{ ok: true }, "not-object"]; rehash(x, "worklog"); }, "E_BAD_DATA", "worklog 条目应为对象");
    expectBad((x) => { x.domains.worklog.data = [[1]]; rehash(x, "worklog"); }, "E_BAD_DATA", "worklog 条目不能是数组");

    // sha256
    for (const label of ["缺 sha256", "sha256 非 hex", "sha256 位数不够"]) {
      expectBad((x) => { delete x.domains.runs.sha256; }, "E_CHECKSUM", label);
    }
    expectBad((x) => { x.domains.runs.sha256 = "not-a-hash"; }, "E_CHECKSUM", "sha256 非 hex");
    expectBad((x) => { x.domains.runs.sha256 = "abc123"; }, "E_CHECKSUM", "sha256 位数不够");
    expectBad((x) => { x.domains.runs.sha256 = "0".repeat(64); }, "E_CHECKSUM", "sha256 全 0");
    expectBad((x) => { x.domains.runs.data.runs[0].status = "tampered"; }, "E_CHECKSUM", "改数据不改校验和");
    expectBad((x) => { x.domains.memory.data.profile.name = "别人"; }, "E_CHECKSUM", "改 memory 不改校验和");
    expectBad((x) => { x.domains.runs.sha256 = null; }, "E_CHECKSUM", "sha256 为 null");

    // 多处问题：全部收进 details，主错误取第一项。
    const multi = expectBad((x) => {
      x.domains.runs.data.runs[0].status = "tampered";
      x.domains.evil = mkEntry("evil", {});
    }, "E_CHECKSUM", "多处问题");
    assert.equal(multi.details.length, 2);
    assert.deepEqual(multi.details.map((d) => d.domain).sort(), ["evil", "runs"]);
    assert.ok(multi.details.every((d) => d.error && d.message && d.domain));
    assert.ok(multi.message.includes("2 项问题"));

    // 顶层 kind / formatVersion 错误优先于域内问题（先校验外层）。
    expectBad((x) => {
      x.formatVersion = 9;
      x.domains.runs.data.runs[0].status = "tampered";
    }, "E_UNSUPPORTED_VERSION", "外层版本优先");
  });

  it("validateBundle：超大文本 / 伪造超大对象返回 E_DATA_TOO_LARGE", () => {
    const big = "x".repeat(b.MAX_EXPORT_BYTES + 1);
    const res = b.validateBundle(big);
    assert.equal(res.ok, false);
    assert.equal(res.error, "E_DATA_TOO_LARGE");
    const white = " ".repeat(b.MAX_EXPORT_BYTES + 1);
    assert.equal(b.validateBundle(white).error, "E_DATA_TOO_LARGE");

    // 对象入参按「格式化后的整包文本」计体积，避免绕过 8MB 上限。
    const hugeObj = {
      kind: b.FORMAT, formatVersion: 1, exportedAt: FIXED_ISO, appVersion: "", domains: {},
      junk: "x".repeat(b.MAX_EXPORT_BYTES + 1),
    };
    const objRes = b.validateBundle(hugeObj);
    assert.equal(objRes.ok, false);
    assert.equal(objRes.error, "E_DATA_TOO_LARGE");
  });

  // ---------- sha256 / 篡改 ----------
  it("sha256 篡改检测：改数据 / 改校验和 / 改文本都拒绝，导入不落盘、不覆盖", () => {
    const { bundle } = exportFixture();

    // 改数据不改 checksum
    const tampered = clone(bundle);
    tampered.domains.runs.data.runs[0].status = "tampered";
    const v1 = b.validateBundle(tampered);
    assert.equal(v1.ok, false);
    assert.equal(v1.error, "E_CHECKSUM");
    assert.equal(v1.details[0].domain, "runs");
    assert.match(v1.details[0].message, /sha256 校验失败/);

    // 改校验和本身
    const badHash = clone(bundle);
    badHash.domains.runs.sha256 = sha256("other");
    assert.equal(b.validateBundle(badHash).error, "E_CHECKSUM");

    // 文本里直接替换
    const text = b.serializeBundle(bundle).replace("run-1", "run-9");
    const vText = b.validateBundle(text);
    assert.equal(vText.ok, false);
    assert.equal(vText.error, "E_CHECKSUM");

    // 导入：已有旧文件的目录不被覆盖，且不产生备份 / 临时文件
    const dst = mkTmp();
    const oldRuns = { version: 1, runs: [{ id: "old-run", status: "done" }] };
    writeJson(dst, FILES.runs, oldRuns);
    writeJson(dst, FILES.memory, FIXTURE_JSON[FILES.memory]);
    writeJson(dst, "chat-history.json", [{ role: "user", text: "keep-chat" }]);
    const before = snapshotTree(dst);

    for (const bad of [tampered, badHash, text]) {
      const res = b.importData(bad, { userData: dst, now: FIXED_NOW });
      assert.equal(res.ok, false);
      assert.equal(res.error, "E_CHECKSUM");
      assert.equal(res.requiresRestart, undefined);
      assert.deepEqual(snapshotTree(dst), before, "校验失败不能改任何文件");
      assert.equal(fs.existsSync(path.join(dst, "agent", "backups")), false, "校验失败不应创建备份目录");
    }

    // 全新目录：拒绝后仍是空的。
    const fresh = mkTmp();
    assert.equal(b.importData(tampered, { userData: fresh, now: FIXED_NOW }).ok, false);
    assert.deepEqual(listFiles(fresh), []);
  });

  // ---------- 导入往返 ----------
  it("导入往返：导出 → 全新嵌套目录 → 还原 12 个文件，重导出与首次完全一致", () => {
    const { src, bundle } = exportFixture();
    const dstParent = mkTmp();
    const dst = path.join(dstParent, "fresh", "nested", "userData"); // 不存在，由导入创建
    assert.equal(fs.existsSync(dst), false);

    const res = b.importData(bundle, { userData: dst, now: FIXED_NOW + 60000 });
    assert.equal(res.ok, true, res.message || "");
    assert.deepEqual(res.imported, EXPECTED_IDS);
    assert.equal(res.requiresRestart, true);
    assert.equal(res.backupDir, null, "全新目录没有旧文件可备份");
    assert.deepEqual(res.warnings, []);

    for (const id of EXPECTED_IDS) {
      const rel = FILES[id];
      const entry = bundle.domains[id];
      const text = readText(dst, rel);
      if (entry.encoding === "jsonl") {
        assert.ok(text.endsWith("\n"));
        assert.equal(text.endsWith("\n\n"), false);
        assert.equal(text, `${entry.data.map((e) => JSON.stringify(e)).join("\n")}\n`);
        assert.deepEqual(text.trimEnd().split("\n").map((line) => JSON.parse(line)), fixtureData(id));
      } else {
        assert.equal(text, `${JSON.stringify(entry.data, null, 2)}\n`, `${id} 两格缩进 + 换行`);
        assert.deepEqual(readJson(dst, rel), fixtureData(id), `${id} 数据还原`);
      }
    }
    // 没有多余文件：没有备份目录、没有临时文件、没有把凭据/原文带过来。
    assert.deepEqual(listFiles(dst), EXPECTED_IDS.map((id) => FILES[id]).sort());
    assert.equal(fs.existsSync(path.join(dst, "agent", "backups")), false);

    // 再导出（同一 now / appVersion）：与首次备份完全相同（数据、校验和、元信息）。
    const again = b.exportData({ userData: dst, now: FIXED_NOW, appVersion: "1.2.3" });
    assert.equal(again.ok, true);
    assert.deepEqual(again.bundle, bundle);
    assert.deepEqual(again.warnings, []);
    // 源目录未被导入改动。
    assert.deepEqual(readJson(src, FILES.runs), FIXTURE_JSON[FILES.runs]);
  });

  it("导入先整包校验：后续域有问题时前面的域也不会被覆盖，且不产生备份目录", () => {
    const { bundle: base } = exportFixture();

    const makeDst = () => {
      const dst = mkTmp();
      writeJson(dst, FILES.memory, { version: 2, profile: { name: "旧名字" }, facts: [], agreements: [], proposals: [], recent: [], meta: { lastGreetDay: null }, updatedAt: 1 });
      writeJson(dst, FILES.runs, { version: 1, runs: [{ id: "old-run", status: "done" }] });
      writeJson(dst, FILES.skills, { version: 1, skills: [{ id: "old-skill", name: "旧技能", instructions: "旧", tools: [] }] });
      writeJson(dst, FILES.worklog, `${JSON.stringify({ at: 1, tool: "old", label: "旧日志", ok: true, decision: "allowed" })}\n`);
      writeJson(dst, "chat-history.json", [{ role: "user", text: "别动我" }]);
      return dst;
    };

    const cases = [
      {
        name: "第二个域（runs）数据被改但校验和未更新",
        build: () => { const x = clone(base); x.domains.runs.data.runs[0].status = "tampered"; return x; },
        error: "E_CHECKSUM",
      },
      {
        name: "第二个域（runs）校验和正确但数据形状不对",
        build: () => { const x = clone(base); x.domains.runs.data = []; rehash(x, "runs"); return x; },
        error: "E_BAD_DATA",
      },
      {
        name: "第二个域（runs）来自更新版本",
        build: () => { const x = clone(base); x.domains.runs.version = 2; return x; },
        error: "E_DOMAIN_VERSION",
      },
      {
        name: "末尾夹带未知数据域",
        build: () => { const x = clone(base); x.domains.evil = mkEntry("evil", {}); return x; },
        error: "E_UNKNOWN_DOMAIN",
      },
      {
        name: "末尾夹带排除域 jobs",
        build: () => { const x = clone(base); x.domains.jobs = mkEntry("jobs", { version: 1, jobs: [] }); return x; },
        error: "E_NOT_EXPORTABLE",
      },
      {
        name: "末尾夹带排除域 credentials",
        build: () => { const x = clone(base); x.domains.credentials = mkEntry("credentials", { apiKeyEncrypted: "enc" }); return x; },
        error: "E_NOT_EXPORTABLE",
      },
      {
        name: "第二个域（runs）的 sha256 被删",
        build: () => { const x = clone(base); delete x.domains.runs.sha256; return x; },
        error: "E_CHECKSUM",
      },
    ];

    for (const c of cases) {
      const dst = makeDst();
      const before = snapshotTree(dst);
      const res = b.importData(c.build(), { userData: dst, now: FIXED_NOW });
      assert.equal(res.ok, false, `${c.name}: 应拒绝`);
      assert.equal(res.error, c.error, `${c.name}: ${res.message || ""}`);
      assert.equal(res.imported, undefined, `${c.name}: 失败不应报告 imported`);
      assert.deepEqual(snapshotTree(dst), before, `${c.name}: 所有文件保持原样（含第一个域 memory）`);
      assert.equal(fs.existsSync(path.join(dst, "agent", "backups")), false, `${c.name}: 不应创建备份目录`);
      assert.deepEqual(tmpLeftovers(dst), [], `${c.name}: 不应残留临时文件`);
    }
  });

  // ---------- 安全备份 ----------
  it("覆盖前把旧文件按相同相对树备份到 agent/backups/import-<时间戳>/；缺失跳过；同刻重名加后缀", () => {
    const { bundle } = exportFixture();
    const dst = mkTmp();
    const oldMemory = `${JSON.stringify({ version: 2, profile: { name: "旧名字" }, facts: [], agreements: [], proposals: [], recent: [], meta: { lastGreetDay: null }, updatedAt: 1 }, null, 2)}\n`;
    const oldRuns = `${JSON.stringify({ version: 1, runs: [{ id: "old-run", status: "done" }] }, null, 2)}\n`;
    const oldWorklog = `${JSON.stringify({ at: 1, tool: "old", label: "旧日志", ok: true, decision: "allowed" })}\n`;
    writeText(dst, FILES.memory, oldMemory);
    writeText(dst, FILES.runs, oldRuns);
    writeText(dst, FILES.worklog, oldWorklog);
    writeJson(dst, "chat-history.json", [{ role: "user", text: "别动我" }]);
    // 注意：skills/routines 等在 dst 中不存在 → 不备份、不生成空目录。

    const res = b.importData(bundle, { userData: dst, now: FIXED_NOW });
    assert.equal(res.ok, true, res.message || "");
    assert.deepEqual(res.imported, EXPECTED_IDS);
    const expectedDir = path.join(dst, "agent", "backups", "import-2026-12-18T03-04-05-000Z");
    assert.equal(res.backupDir, expectedDir);
    assert.equal(fs.statSync(res.backupDir).isDirectory(), true);

    // 旧文件按同相对树逐字节备份。
    assert.equal(readText(res.backupDir, FILES.memory), oldMemory);
    assert.equal(readText(res.backupDir, FILES.runs), oldRuns);
    assert.equal(readText(res.backupDir, FILES.worklog), oldWorklog);
    // 缺失的目标文件不产生备份项 / 空目录；未导入域的文件（chat-history）不备份。
    assert.equal(fs.existsSync(path.join(res.backupDir, FILES.skills)), false);
    assert.equal(fs.existsSync(path.join(res.backupDir, FILES.routines)), false);
    assert.equal(fs.existsSync(path.join(res.backupDir, "assistant")), false);
    assert.equal(fs.existsSync(path.join(res.backupDir, "chat-history.json")), false);
    assert.deepEqual(listFiles(res.backupDir), [FILES.worklog, FILES.memory, FILES.runs].sort());

    // 目标已换成备份内容；无关文件不动；无临时文件。
    assert.deepEqual(readJson(dst, FILES.memory), fixtureData("memory"));
    assert.deepEqual(readJson(dst, FILES.runs), fixtureData("runs"));
    assert.equal(readText(dst, FILES.worklog), WORKLOG_TEXT);
    assert.deepEqual(readJson(dst, "chat-history.json"), [{ role: "user", text: "别动我" }]);
    assert.deepEqual(tmpLeftovers(dst), []);

    // 同一时刻再导入：不能覆盖上一份备份，目录名追加 -2，里面存的是「第二次覆盖前」的文件。
    const res2 = b.importData(bundle, { userData: dst, now: () => FIXED_NOW });
    assert.equal(res2.ok, true);
    assert.equal(res2.backupDir, `${expectedDir}-2`);
    assert.deepEqual(readJson(res2.backupDir, FILES.runs), fixtureData("runs"), "第二次备份的是第一次导入后的新数据");
    assert.equal(readText(res2.backupDir, FILES.worklog), WORKLOG_TEXT);
    // 第一份备份仍在。
    assert.equal(readText(res.backupDir, FILES.runs), oldRuns);
    assert.equal(fs.existsSync(`${expectedDir}-3`), false);
    assert.deepEqual(tmpLeftovers(dst), []);
  });

  it("目标路径已存在且不是普通文件时，写盘前中止（不覆盖其他域、不产生备份）", () => {
    const { bundle } = exportFixture();
    const dst = mkTmp();
    writeJson(dst, FILES.memory, { version: 2, profile: { name: "旧" } });
    fs.mkdirSync(fileIn(dst, FILES.runs), { recursive: true });
    const before = snapshotTree(dst);

    const res = b.importData(bundle, { userData: dst, now: FIXED_NOW });
    assert.equal(res.ok, false);
    assert.equal(res.error, "E_TARGET_NOT_FILE");
    assert.equal(res.details[0].domain, "runs");
    assert.deepEqual(snapshotTree(dst), before, "memory 也不被覆盖");
    assert.equal(fs.existsSync(path.join(dst, "agent", "backups")), false);
    assert.deepEqual(tmpLeftovers(dst), []);
  });

  it("导入时再兜底剥离疑似密钥字段（手改/旧备份夹带也不会落盘），并给出警告", () => {
    const src = mkTmp();
    writeJson(src, FILES.runs, FIXTURE_JSON[FILES.runs]);
    const exported = b.exportData({ userData: src, now: FIXED_NOW });
    assert.equal(exported.ok, true);

    const bundle = clone(exported.bundle);
    bundle.domains.runs.data.apiKey = "IMPORT_SENTINEL_apiKey";
    bundle.domains.runs.data.runs[0].meta = { token: "IMPORT_SENTINEL_token", keep: "keep-me" };
    rehash(bundle, "runs"); // 攻击者自己把校验和算对
    const snapshot = clone(bundle);

    const checked = b.validateBundle(bundle);
    assert.equal(checked.ok, true, "校验只看结构和校验和，不改数据");
    assert.deepEqual(checked.bundle, snapshot);

    const dst = mkTmp();
    const res = b.importData(bundle, { userData: dst, now: FIXED_NOW });
    assert.equal(res.ok, true, res.message || "");
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /已忽略 2 个疑似密钥字段/);
    assert.ok(res.warnings[0].includes("runs.apiKey"));
    assert.equal(res.warnings[0].includes("IMPORT_SENTINEL"), false);

    const writtenText = readText(dst, FILES.runs);
    assert.equal(writtenText.includes("IMPORT_SENTINEL"), false, "疑似密钥值不落盘");
    const written = JSON.parse(writtenText);
    assert.equal("apiKey" in written, false);
    assert.equal("token" in written.runs[0].meta, false);
    assert.equal(written.runs[0].meta.keep, "keep-me");
    assert.equal(written.runs[0].status, "done");
    // 输入对象不被修改。
    assert.deepEqual(bundle, snapshot);
    // 写入后的文件是干净数据（可被导入），不受原 bundle 的校验和影响。
    assert.equal(b.validateBundle({ ...exported.bundle, domains: { ...exported.bundle.domains, runs: { ...exported.bundle.domains.runs, data: written, sha256: sha256(JSON.stringify(written)) } } }).ok, true);
  });

  // ---------- JSONL ----------
  it("JSONL：空行/CRLF 导出为对象数组，导入一行一条 + 换行；空文件与坏行各有处理", () => {
    const src = mkTmp();
    const e1 = { at: FIXED_NOW, tool: "bot_remember", label: "一", ok: true, decision: "accepted" };
    const e2 = { at: FIXED_NOW + 1, tool: "open_url", label: "二", ok: false, decision: "denied" };
    writeText(src, FILES.worklog, `${JSON.stringify(e1)}\r\n\r\n${JSON.stringify(e2)}\n\n`);
    writeJson(src, FILES.runs, FIXTURE_JSON[FILES.runs]);

    const res = b.exportData({ userData: src, now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.equal(res.bundle.domains.worklog.encoding, "jsonl");
    assert.deepEqual(res.bundle.domains.worklog.data, [e1, e2], "空行跳过，CRLF 兼容，保持条目顺序");
    assert.equal(b.validateBundle(res.bundle).ok, true);

    const dst = mkTmp();
    const imported = b.importData(res.bundle, { userData: dst, now: FIXED_NOW });
    assert.equal(imported.ok, true);
    const text = readText(dst, FILES.worklog);
    assert.equal(text, `${JSON.stringify(e1)}\n${JSON.stringify(e2)}\n`, "一行一条 + 结尾换行，无空行、无缩进");
    assert.equal(text.includes("\n\n"), false);
    assert.deepEqual(b.domainState({ userData: dst }).domains.find((d) => d.id === "worklog").count, 2);
    assert.equal(b.validateBundle(b.exportData({ userData: dst, now: FIXED_NOW }).bundle).ok, true);

    // 只有空白的 JSONL 文件：存在即纳入（data 为 []），导入写成 0 字节空文件。
    const emptySrc = mkTmp();
    writeText(emptySrc, FILES.worklog, "\n  \n");
    const emptyRes = b.exportData({ userData: emptySrc, now: FIXED_NOW });
    assert.equal(emptyRes.ok, true);
    assert.deepEqual(Object.keys(emptyRes.bundle.domains), ["worklog"]);
    assert.deepEqual(emptyRes.bundle.domains.worklog.data, []);
    assert.equal(emptyRes.bundle.domains.worklog.sha256, sha256("[]"));
    const emptyDst = mkTmp();
    assert.equal(b.importData(emptyRes.bundle, { userData: emptyDst, now: FIXED_NOW }).ok, true);
    assert.equal(readText(emptyDst, FILES.worklog), "");
    assert.equal(fs.statSync(fileIn(emptyDst, FILES.worklog)).size, 0);
    const emptyState = b.domainState({ userData: emptyDst }).domains.find((d) => d.id === "worklog");
    assert.equal(emptyState.exists, true);
    assert.equal(emptyState.bytes, 0);
    assert.equal(emptyState.count, 0);
    assert.equal(emptyState.error, undefined);

    // 坏行 / 非对象行：导出直接失败并指出行号，不产出半截备份。
    const badSrc = mkTmp();
    writeText(badSrc, FILES.worklog, `${JSON.stringify(e1)}\nnot json\n${JSON.stringify(e2)}\n`);
    const badRes = b.exportData({ userData: badSrc, now: FIXED_NOW });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.error, "E_BAD_DATA");
    assert.equal(badRes.details[0].domain, "worklog");
    assert.match(badRes.details[0].message, /第 2 行/);
    assert.equal(badRes.bundle, undefined);

    const nonObjSrc = mkTmp();
    writeText(nonObjSrc, FILES.worklog, "[1,2,3]\n");
    const nonObjRes = b.exportData({ userData: nonObjSrc, now: FIXED_NOW });
    assert.equal(nonObjRes.ok, false);
    assert.equal(nonObjRes.error, "E_BAD_DATA");
    assert.match(nonObjRes.details[0].message, /第 1 行不是对象/);
  });

  // ---------- 按域清理 ----------
  it("clearDomainData：可清理域写回各自空值；不可清理 / 排除域 / 未知 id 一律拒绝且不改文件", () => {
    const dir = mkTmp();
    seedFixture(dir);
    writeJson(dir, "agent/jobs.json", EXCLUDED_JSON["agent/jobs.json"]);
    writeJson(dir, "agent/credentials.json", EXCLUDED_JSON["agent/credentials.json"]);
    writeJson(dir, "chat-history.json", EXCLUDED_JSON["chat-history.json"]);
    const before = snapshotTree(dir);

    for (const id of NON_CLEARABLE) {
      const res = b.clearDomainData(id, { userData: dir, now: FIXED_NOW });
      assert.equal(res.ok, false, `${id} 不可清理`);
      assert.equal(res.error, "E_NOT_CLEARABLE", id);
      assert.equal(typeof res.message, "string");
      assert.equal(fs.existsSync(fileIn(dir, FILES[id])), true, `${id} 文件仍在`);
    }
    for (const id of ["jobs", "credentials", "chatHistory", "chat"]) {
      const res = b.clearDomainData(id, { userData: dir, now: FIXED_NOW });
      assert.equal(res.ok, false, `${id} 不在本模块清理范围`);
      assert.equal(res.error, "E_NOT_CLEARABLE", id);
    }
    for (const id of ["nope", "", "../memory", "runs/../runs", null, undefined, 42, "__proto__", "constructor"]) {
      const res = b.clearDomainData(id, { userData: dir, now: FIXED_NOW });
      assert.equal(res.ok, false, `${String(id)} 未知`);
      assert.equal(res.error, "E_UNKNOWN_DOMAIN", String(id));
    }
    // 拒绝路径全部零写入。
    assert.deepEqual(snapshotTree(dir), before, "所有拒绝分支都不应改任何文件");
    assert.deepEqual(tmpLeftovers(dir), []);

    // 可清理域：逐域写回空值，其他文件不受影响。
    const expectedJson = {
      memory: { version: 3, profile: { name: "" }, facts: [], agreements: [], proposals: [], recent: [], threads: [], attention: { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 }, meta: { lastGreetDay: null }, updatedAt: FIXED_NOW },
      skills: { version: 1, skills: [] },
      runs: { version: 1, runs: [] },
      automation: { version: 1, seen: [] },
      toolPolicy: { version: 2, rules: [] },
      folders: { version: 1, folders: [] },
      notes: { version: 1, notes: [] },
    };
    for (const id of CLEARABLE) {
      const res = b.clearDomainData(id, { userData: dir, now: FIXED_NOW });
      assert.equal(res.ok, true, `${id}: ${res.message || ""}`);
      assert.equal(res.id, id);
      const file = fileIn(dir, FILES[id]);
      if (id === "worklog") {
        assert.equal(readText(dir, FILES.worklog), "", "worklog 空值是 0 字节");
        assert.equal(fs.statSync(file).size, 0);
      } else {
        assert.equal(readText(dir, FILES[id]), `${JSON.stringify(expectedJson[id], null, 2)}\n`, `${id} 空值两格缩进 + 换行`);
        assert.deepEqual(readJson(dir, FILES[id]), expectedJson[id]);
      }
    }
    // 未被清理的域与排除文件仍原样。
    for (const id of [...NON_CLEARABLE, "jobs", "credentials", "chatHistory"]) {
      const rel = FILES[id] || `agent/${id}.json`;
      assert.deepEqual(snapshotTree(dir)[rel], before[rel], `${id} 不应被清理动作改动`);
    }
    assert.deepEqual(tmpLeftovers(dir), []);
    // 清理后再看 domainState：文件都在，count 归零。
    const afterState = b.domainState({ userData: dir });
    for (const id of CLEARABLE) {
      const d = afterState.domains.find((x) => x.id === id);
      assert.equal(d.exists, true, id);
      assert.equal(d.count, 0, id);
      assert.equal(d.error, undefined, id);
    }
    assert.equal(afterState.domains.find((d) => d.id === "routines").count, 1, "例程未被清");
  });

  it("clearDomainData：缺失文件也写入空值（建父目录），参数/路径错误不抛异常", () => {
    const dir = mkTmp();
    const notes = b.clearDomainData("notes", { userData: dir, now: FIXED_NOW });
    assert.equal(notes.ok, true);
    assert.deepEqual(readJson(dir, FILES.notes), { version: 1, notes: [] });

    const dir2 = mkTmp();
    assert.equal(b.clearDomainData("worklog", { userData: dir2, now: FIXED_NOW }).ok, true);
    assert.equal(readText(dir2, FILES.worklog), "");
    assert.equal(fs.existsSync(fileIn(dir2, FILES.worklog)), true);

    const dir3 = mkTmp();
    assert.equal(b.clearDomainData("memory", { userData: dir3, now: FIXED_NOW }).ok, true);
    assert.deepEqual(readJson(dir3, FILES.memory), {
      version: 3, profile: { name: "" }, facts: [], agreements: [], proposals: [], recent: [], threads: [], attention: { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 }, meta: { lastGreetDay: null }, updatedAt: FIXED_NOW,
    });

    assert.equal(b.clearDomainData("notes", {}).error, "E_BAD_USERDATA");
    assert.equal(b.clearDomainData("notes", { userData: 123 }).error, "E_BAD_USERDATA");
    assert.equal(b.clearDomainData("notes", null).error, "E_BAD_USERDATA");
  });

  // ---------- 文件接口 ----------
  it("exportToFile / importFromFile：文件往返、BOM、参数与读取错误", () => {
    const { src, bundle } = exportFixture();
    const outRoot = mkTmp();
    const out = path.join(outRoot, "out", "deep", "backup.json"); // 父目录不存在，自动创建
    const res = b.exportToFile(out, { userData: src, now: FIXED_NOW, appVersion: "7.8.9" });
    assert.equal(res.ok, true, res.message || "");
    assert.equal(res.file, path.resolve(out));
    assert.equal(res.bytes, fs.statSync(out).size);
    assert.equal(res.bytes, Buffer.byteLength(readText(outRoot, "out/deep/backup.json"), "utf8"));
    assert.deepEqual(res.domains, EXPECTED_IDS);
    assert.equal(res.exportedAt, FIXED_ISO);
    assert.deepEqual(res.warnings, []);
    const text = fs.readFileSync(out, "utf8");
    assert.ok(text.endsWith("\n"));
    assert.deepEqual(JSON.parse(text).domains, bundle.domains);
    assert.equal(b.validateBundle(text).ok, true);
    assert.deepEqual(tmpLeftovers(outRoot), []);

    // 覆盖已存在的导出文件：先塞垃圾，再导出，结果仍是完整合法备份，且无临时残留。
    fs.writeFileSync(out, "old junk", "utf8");
    const overwritten = b.exportToFile(out, { userData: src, now: FIXED_NOW, appVersion: "7.8.9" });
    assert.equal(overwritten.ok, true);
    assert.equal(overwritten.bytes, fs.statSync(out).size);
    assert.equal(b.validateBundle(fs.readFileSync(out, "utf8")).ok, true);
    assert.deepEqual(tmpLeftovers(outRoot), []);

    // 导入到全新目录。
    const dstParent = mkTmp();
    const dst = path.join(dstParent, "restored");
    const imported = b.importFromFile(out, { userData: dst, now: FIXED_NOW });
    assert.equal(imported.ok, true, imported.message || "");
    assert.deepEqual(imported.imported, EXPECTED_IDS);
    assert.equal(imported.requiresRestart, true);
    assert.equal(imported.backupDir, null);
    assert.deepEqual(imported.warnings, []);
    for (const id of EXPECTED_IDS) {
      if (id === "worklog") continue;
      assert.deepEqual(readJson(dst, FILES[id]), fixtureData(id), id);
    }
    assert.equal(readText(dst, FILES.worklog), WORKLOG_TEXT);
    assert.deepEqual(listFiles(dst), EXPECTED_IDS.map((id) => FILES[id]).sort());
    assert.deepEqual(tmpLeftovers(dst), []);

    // UTF-8 BOM 的备份文件也能读。
    const bomFile = writeText(outRoot, "out/deep/bom.json", `\uFEFF${text}`);
    const fromBom = b.importFromFile(bomFile, { userData: mkTmp(), now: FIXED_NOW });
    assert.equal(fromBom.ok, true, fromBom.message || "");
    assert.equal(b.validateBundle(`\uFEFF${text}`).ok, true);

    // 错误分支：缺文件 / 目录 / 非法 JSON / 空参数 / 缺 userData。
    assert.equal(b.importFromFile(path.join(outRoot, "nope.json"), { userData: mkTmp() }).error, "E_READ");
    assert.equal(b.importFromFile(outRoot, { userData: mkTmp() }).error, "E_READ");
    const junk = writeText(outRoot, "junk.json", "{ nope");
    assert.equal(b.importFromFile(junk, { userData: mkTmp() }).error, "E_BAD_BUNDLE");
    assert.equal(b.importFromFile("", { userData: mkTmp() }).error, "E_BAD_FILE");
    assert.equal(b.importFromFile(out, {}).error, "E_BAD_USERDATA");
    assert.equal(b.exportToFile("", { userData: src }).error, "E_BAD_FILE");
    const notWritten = path.join(outRoot, "should-not-exist.json");
    assert.equal(b.exportToFile(notWritten, {}).error, "E_BAD_USERDATA");
    assert.equal(fs.existsSync(notWritten), false);
    // 导出目标本身是目录 → 失败但不崩、不残留临时文件。
    const dirTarget = path.join(outRoot, "a-directory");
    fs.mkdirSync(dirTarget);
    assert.equal(b.exportToFile(dirTarget, { userData: src, now: FIXED_NOW }).error, "E_WRITE");
    assert.equal(fs.existsSync(dirTarget), true);
    assert.equal(fs.statSync(dirTarget).isDirectory(), true);
    assert.deepEqual(tmpLeftovers(outRoot), []);
  });

  it("体积上限：导出 > 8MB 返回 E_DATA_TOO_LARGE，导入超大文件在读取前拒绝", () => {
    // 单个数据文件超限 → 导出失败。
    const bigDir = mkTmp();
    const bigText = "x".repeat(b.MAX_EXPORT_BYTES + 1024);
    writeJson(bigDir, FILES.assistantEvents, [{ id: "big", text: bigText }]);
    const res = b.exportData({ userData: bigDir, now: FIXED_NOW });
    assert.equal(res.ok, false);
    assert.equal(res.error, "E_DATA_TOO_LARGE");
    assert.equal(res.details[0].domain, "assistantEvents");

    const out = path.join(mkTmp(), "too-big-backup.json");
    const fileRes = b.exportToFile(out, { userData: bigDir, now: FIXED_NOW });
    assert.equal(fileRes.ok, false);
    assert.equal(fileRes.error, "E_DATA_TOO_LARGE");
    assert.equal(fs.existsSync(out), false, "超限时不写出文件");
    assert.equal(fs.existsSync(`${out}.tmp-export`), false);

    // 每个文件都不到 8MB，但整包（格式化后）超过 8MB → 最终打包时拒绝，且没有逐域 details。
    const sumDir = mkTmp();
    writeJson(sumDir, FILES.assistantEvents, [{ id: "a", text: "a".repeat(4.6 * 1024 * 1024) }]);
    writeJson(sumDir, FILES.assistantRules, { version: 1, rules: [{ id: "u1", title: "big", giant: "b".repeat(4.6 * 1024 * 1024) }] });
    for (const id of ["assistantEvents", "assistantRules"]) {
      assert.ok(fs.statSync(fileIn(sumDir, FILES[id])).size < b.MAX_EXPORT_BYTES, `${id} 单文件应小于上限`);
    }
    const sumRes = b.exportData({ userData: sumDir, now: FIXED_NOW });
    assert.equal(sumRes.ok, false);
    assert.equal(sumRes.error, "E_DATA_TOO_LARGE");
    assert.equal(sumRes.details, undefined, "整包超限没有逐域 details");
    assert.equal(sumRes.bundle, undefined);
    const sumOut = path.join(mkTmp(), "sum-too-big.json");
    assert.equal(b.exportToFile(sumOut, { userData: sumDir, now: FIXED_NOW }).error, "E_DATA_TOO_LARGE");
    assert.equal(fs.existsSync(sumOut), false);

    // 导入端：超大文件在 readFile 之前就拒绝（文件内容不是 JSON 也无妨）。
    const hugeFile = path.join(mkTmp(), "huge.json");
    fs.writeFileSync(hugeFile, Buffer.alloc(b.MAX_EXPORT_BYTES + 1, 0x20));
    const dst = mkTmp();
    const fromBig = b.importFromFile(hugeFile, { userData: dst, now: FIXED_NOW });
    assert.equal(fromBig.ok, false);
    assert.equal(fromBig.error, "E_DATA_TOO_LARGE");
    assert.deepEqual(listFiles(dst), []);
    assert.equal(fs.existsSync(path.join(dst, "agent", "backups")), false);
  });

  // ---------- 越界与边界 ----------
  it("不写 userData 之外：越权域 id 被拒、相邻目录与 userData 内无关文件不受影响", () => {
    const { bundle } = exportFixture();
    const dst = mkTmp();
    const sibling = mkTmp();
    writeJson(sibling, "agent/runs.json", { version: 1, runs: [{ id: "sibling-run" }] });
    writeText(sibling, "outside.txt", "outside-sentinel");
    const siblingBefore = snapshotTree(sibling);

    for (const evilId of ["../outside", "../../etc/passwd", "/etc/passwd", "agent/../../escape", "..\\escape"]) {
      const bad = clone(bundle);
      bad.domains[evilId] = { schema: evilId, version: 1, encoding: "json", data: {}, sha256: sha256("{}") };
      const res = b.importData(bad, { userData: dst, now: FIXED_NOW });
      assert.equal(res.ok, false, `${evilId} 应被拒`);
      assert.equal(res.error, "E_UNKNOWN_DOMAIN", evilId);
    }
    assert.deepEqual(listFiles(dst), [], "越权 id 不会创建任何文件");
    assert.deepEqual(snapshotTree(sibling), siblingBefore, "相邻目录不受影响");
    assert.equal(fs.existsSync(fileIn(sibling, "outside.txt")), true);

    // 正常导入也不碰相邻目录 / userData 内无关文件。
    writeJson(dst, "chat-history.json", [{ role: "user", text: "keep" }]);
    const chatBefore = readText(dst, "chat-history.json");
    const ok = b.importData(bundle, { userData: dst, now: FIXED_NOW });
    assert.equal(ok.ok, true);
    assert.equal(readText(dst, "chat-history.json"), chatBefore);
    assert.deepEqual(snapshotTree(sibling), siblingBefore);

    // 越权 / 未知 id 的清理同样不触碰任何东西。
    assert.equal(b.clearDomainData("../outside", { userData: dst, now: FIXED_NOW }).error, "E_UNKNOWN_DOMAIN");
    assert.equal(b.clearDomainData("/etc/passwd", { userData: dst, now: FIXED_NOW }).error, "E_UNKNOWN_DOMAIN");
    assert.deepEqual(snapshotTree(sibling), siblingBefore);
    assert.deepEqual(tmpLeftovers(dst), []);
  });

  it("空备份可以导入（imported=[]，什么都不写）；坏参数不抛异常", () => {
    const src = mkTmp();
    const empty = b.exportData({ userData: src, now: FIXED_NOW });
    assert.equal(empty.ok, true);
    const dst = mkTmp();
    const res = b.importData(empty.bundle, { userData: dst, now: FIXED_NOW });
    assert.equal(res.ok, true);
    assert.deepEqual(res.imported, []);
    assert.equal(res.backupDir, null);
    assert.equal(res.requiresRestart, true);
    assert.deepEqual(listFiles(dst), []);
    assert.equal(fs.existsSync(path.join(dst, "agent", "backups")), false);

    // importData 的参数/输入错误：
    assert.equal(b.importData(empty.bundle, {}).error, "E_BAD_USERDATA");
    assert.equal(b.importData(empty.bundle, null).error, "E_BAD_USERDATA");
    assert.equal(b.importData("not-json", { userData: dst }).error, "E_BAD_BUNDLE");
    assert.equal(b.importData(null, { userData: dst }).error, "E_BAD_BUNDLE");
    assert.equal(b.importData([], { userData: dst }).error, "E_BAD_BUNDLE");
    assert.deepEqual(listFiles(dst), []);
  });
});
