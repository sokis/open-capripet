"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

function arg(name, fallback) {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const minutes = Math.max(1, Number(arg("minutes", 480)) || 480);
const intervalSec = Math.max(5, Number(arg("interval", 60)) || 60);
const mode = arg("mode", "idle");
if (!["idle", "quiet"].includes(mode)) throw new Error("--mode 仅支持 idle 或 quiet");
const out = path.resolve(arg("out", `/tmp/xiaojie-soak-${mode}.json`));
const app = path.join(__dirname, "..", "..", "小羯桌宠.app", "Contents", "MacOS", "Electron");
if (!fs.existsSync(app)) throw new Error("缺少已构建的小羯桌宠.app，请先运行 pnpm app:build");

const userData = fs.mkdtempSync(path.join(os.tmpdir(), `xiaojie-soak-${mode}-`));
if (mode === "quiet") {
  fs.writeFileSync(path.join(userData, "pet-state.json"), JSON.stringify({ settings: { quiet: true } }));
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(app, [`--user-data-dir=${userData}`, "--no-sandbox"], {
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
let earlyExit = null;
let finishing = false;
child.stdout.on("data", (chunk) => { output = `${output}${chunk}`.slice(-200000); });
child.stderr.on("data", (chunk) => { output = `${output}${chunk}`.slice(-200000); });
child.on("exit", (code, signal) => {
  earlyExit = { code, signal, at: new Date().toISOString() };
  setImmediate(finish);
});

function processes() {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,%cpu=,rss=,command="], { encoding: "utf8" })
    .split("\n").filter(Boolean).map((line) => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/);
      return match ? { pid: Number(match[1]), ppid: Number(match[2]), cpu: Number(match[3]), rssKb: Number(match[4]), command: match[5] } : null;
    }).filter(Boolean);
  const children = new Map();
  for (const row of rows) {
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row.pid);
  }
  const ids = new Set([child.pid]);
  const queue = [child.pid];
  while (queue.length) {
    for (const next of children.get(queue.shift()) || []) {
      if (!ids.has(next)) { ids.add(next); queue.push(next); }
    }
  }
  return rows.filter((row) => ids.has(row.pid));
}

function sample() {
  const rows = processes();
  return {
    at: new Date().toISOString(),
    processes: rows.length,
    cpuPct: rows.reduce((sum, row) => sum + row.cpu, 0),
    rssKb: rows.reduce((sum, row) => sum + row.rssKb, 0),
  };
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

function stop() {
  if (earlyExit || !child.pid) return;
  try { child.kill("SIGTERM"); } catch { /* 已退出 */ }
  setTimeout(() => {
    if (!earlyExit) {
      try { child.kill("SIGKILL"); } catch { /* 已退出 */ }
    }
  }, 3000).unref();
}

const samples = [];
const startedAt = new Date();
const timer = setInterval(() => {
  try { samples.push(sample()); } catch (error) { samples.push({ at: new Date().toISOString(), error: error.message }); }
}, intervalSec * 1000);
let deadline = null;

function finish() {
  if (finishing) return;
  finishing = true;
  clearInterval(timer);
  // 应用提前退出时，总时长定时器仍会 ref 住事件循环；不清掉就会空等到
  // 请求的时长（默认 8 小时）才返回。
  if (deadline) clearTimeout(deadline);
  try { samples.push(sample()); } catch { /* 进程已退出时保留此前样本 */ }
  const cpu = samples.filter((s) => Number.isFinite(s.cpuPct)).map((s) => s.cpuPct);
  const rss = samples.filter((s) => Number.isFinite(s.rssKb)).map((s) => s.rssKb);
  const firstRss = rss[0] || null;
  const lastRss = rss.at(-1) || null;
  const report = {
    version: 1,
    mode,
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    requestedMinutes: minutes,
    intervalSec,
    earlyExit,
    summary: {
      samples: samples.length,
      avgCpuPct: cpu.length ? cpu.reduce((a, b) => a + b, 0) / cpu.length : null,
      p95CpuPct: percentile(cpu, 0.95),
      maxCpuPct: cpu.length ? Math.max(...cpu) : null,
      firstRssKb: firstRss,
      lastRssKb: lastRss,
      maxRssKb: rss.length ? Math.max(...rss) : null,
      rssGrowthPct: firstRss && lastRss !== null ? (lastRss - firstRss) / firstRss * 100 : null,
    },
    samples,
    outputTail: output.slice(-20000),
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(`${out}\n${JSON.stringify(report.summary)}`);
  stop();
  // 这个定时器必须 ref 住事件循环：清掉总时长定时器后，提前退出时已没有其他
  // 活动句柄；若这里 unref，进程会在清理临时 userData、设置退出码之前就结束。
  setTimeout(() => {
    fs.rmSync(userData, { recursive: true, force: true });
    process.exitCode = earlyExit ? 1 : 0;
  }, 3500);
}

deadline = setTimeout(finish, minutes * 60 * 1000);
process.on("SIGINT", finish);
process.on("SIGTERM", finish);
