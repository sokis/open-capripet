// pet-tool.test.js — 只读 CLI 的行为契约：临时 userData 夹具，不碰真实数据。
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..", "..", "..");
const CLI = path.join(ROOT, "apps", "desktop", "scripts", "pet-tool.mjs");

function run(args, userData) {
  const r = spawnSync(process.execPath, [CLI, ...args, "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, XPET_USER_DATA: userData },
  });
  return { status: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}

function fixture(seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-tool-"));
  seed(dir);
  return dir;
}

test("list：active 工具都有 cli；pet.* 可写；配置写入仍是 planned", () => {
  const dir = fixture(() => {});
  try {
    const { status, out } = run(["list"], dir);
    assert.equal(status, 0);
    assert.equal(out.ok, true);
    const tools = out.data.tools;
    const active = tools.filter((t) => t.status === "active");
    assert.ok(active.length >= 8);
    for (const t of active) assert.ok(t.cli, `${t.id} 缺少 cli`);

    const petTools = active.filter((t) => t.id.startsWith("pet."));
    assert.ok(petTools.length >= 7, "pet.* 应已接通");
    assert.ok(petTools.some((t) => t.id === "pet.query" && t.mode === "read"));
    assert.ok(petTools.some((t) => t.id === "pet.move" && t.mode === "write"));

    const planned = tools.filter((t) => t.status === "planned");
    assert.ok(planned.length >= 9);
    for (const t of planned) assert.equal(t.mode, "write");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("telemetry.tail：按 kind 过滤并遵守 lines 上限", () => {
  const dir = fixture((d) => {
    fs.mkdirSync(path.join(d, "telemetry"), { recursive: true });
    const rows = [];
    for (let i = 0; i < 20; i++) {
      rows.push(JSON.stringify({ kind: i % 2 ? "event" : "metric", at: i }));
    }
    fs.writeFileSync(path.join(d, "telemetry", "current.jsonl"), rows.join("\n") + "\n");
  });
  try {
    const { status, out } = run(["telemetry.tail", "--lines", "3", "--kind", "event"], dir);
    assert.equal(status, 0);
    assert.equal(out.data.records.length, 3);
    for (const rec of out.data.records) assert.equal(rec.kind, "event");
    assert.equal(out.data.records[2].at, 19);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("state.get：不泄露窗口坐标", () => {
  const dir = fixture((d) => {
    fs.writeFileSync(
      path.join(d, "pet-state.json"),
      JSON.stringify({ settings: { volume: 0.5 }, rev: 7, x: 10, y: 20, width: 128, height: 128 }),
    );
  });
  try {
    const { status, out } = run(["state.get"], dir);
    assert.equal(status, 0);
    assert.deepEqual(Object.keys(out.data).sort(), ["rev", "settings"]);
    assert.equal(out.data.rev, 7);
    assert.equal(out.data.settings.volume, 0.5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("logs.tail：默认脱敏，--raw 保留原文", () => {
  const home = os.homedir();
  const dir = fixture((d) => {
    fs.writeFileSync(path.join(d, ".gate.log"), `boot ${d}\nERROR boom ${home}/x\n`);
  });
  try {
    const masked = run(["logs.tail"], dir);
    assert.equal(masked.status, 0);
    const joined = masked.out.data.lines.join("\n");
    assert.ok(joined.includes("<userData>"), joined);
    assert.ok(!joined.includes(dir), "脱敏后不应出现 userData 绝对路径");
    assert.ok(!joined.includes(`${home}/x`), "脱敏后不应出现 home 绝对路径");

    const raw = run(["logs.tail", "--raw"], dir);
    assert.ok(raw.out.data.lines.join("\n").includes(`${home}/x`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("错误码：planned / unknown / 缺数据", () => {
  const dir = fixture(() => {});
  try {
    const planned = run(["settings.set", "--key", "volume", "--value", "0.2"], dir);
    assert.equal(planned.status, 2);
    assert.equal(planned.out.code, "E_TOOL_PLANNED");

    const unknown = run(["no.such.tool"], dir);
    assert.equal(unknown.status, 2);
    assert.equal(unknown.out.code, "E_TOOL_UNKNOWN");

    const missing = run(["plugin.logs", "--id", "nobody"], dir);
    assert.equal(missing.status, 2);
    assert.equal(missing.out.code, "E_DATA_MISSING");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("plugins.list：合并内置与 store，builtin 恒启用", () => {
  const dir = fixture((d) => {
    fs.mkdirSync(path.join(d, "plugins", "acme"), { recursive: true });
    fs.writeFileSync(
      path.join(d, "plugins", "store.json"),
      JSON.stringify({
        version: 1,
        plugins: [{ id: "acme", enabled: false, installedAt: "2026-01-01T00:00:00.000Z", mainHash: "h" }],
      }),
    );
    fs.writeFileSync(
      path.join(d, "plugins", "acme", "plugin.json"),
      JSON.stringify({ id: "acme", name: "Acme", version: "0.1.0", main: "main.js" }),
    );
  });
  try {
    const { status, out } = run(["plugins.list"], dir);
    assert.equal(status, 0);
    const byId = new Map(out.data.plugins.map((p) => [p.id, p]));
    if (fs.existsSync(path.join(ROOT, "plugins", "builtin"))) {
      assert.ok(byId.has("telemetry"));
      assert.equal(byId.get("telemetry").builtin, true);
      assert.equal(byId.get("telemetry").enabled, true);
    } else {
      assert.equal(byId.has("telemetry"), false, "公开快照不含内置插件");
    }
    assert.equal(byId.get("acme").enabled, false);
    assert.equal(byId.get("acme").name, "Acme");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
