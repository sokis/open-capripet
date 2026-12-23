// sys.js — 系统状态采样（CPU / 内存 / 磁盘）。
// CPU 用两次快照差值，避免瞬时值误报。行为与原先 main.js 内一致。
"use strict";
const os = require("os");
const platform = require("./platform");

let prevCpu = null;

function cpuSnapshot() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    for (const t of Object.values(c.times)) total += t;
    idle += c.times.idle;
  }
  return { idle, total };
}

function cpuPct() {
  const cur = cpuSnapshot();
  if (!prevCpu) { prevCpu = cur; return 0; }
  const dt = cur.total - prevCpu.total;
  const di = cur.idle - prevCpu.idle;
  prevCpu = cur;
  if (dt <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((1 - di / dt) * 100)));
}

function collectStats(busyCpuPct) {
  const cpu = cpuPct();
  const memTotal = os.totalmem();
  const mem = memTotal ? Math.round((1 - os.freemem() / memTotal) * 100) : null;
  const disk = platform.diskUsagePct();
  return { cpu, mem, disk, busy: cpu >= busyCpuPct };
}

module.exports = { cpuPct, collectStats };
