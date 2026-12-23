"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

function arg(name, fallback) {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const minutes = Math.max(1, Number(arg("minutes", 60)) || 60);
const out = path.resolve(arg("out", "/tmp/xiaojie-mixed-soak.json"));
const root = path.join(__dirname, "..", "..");
const runner = path.join(root, "apps", "desktop", "scripts", "gate.mjs");
const groups = ["quick", "scene", "skin-hotswap", "assistant", "chat"];
const startedAt = Date.now();
const iterations = [];
let failed = 0;

while (Date.now() - startedAt < minutes * 60 * 1000) {
  const iteration = { index: iterations.length + 1, startedAt: new Date().toISOString(), gates: [] };
  for (const group of groups) {
    const started = Date.now();
    const result = spawnSync(process.execPath, [runner, group], {
      cwd: root,
      env: { ...process.env, GATE_PAUSE_MS: "600" },
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 240000,
      killSignal: "SIGKILL",
    });
    const output = `${result.stdout || ""}\n${result.stderr || ""}`;
    const item = {
      group,
      status: result.status,
      signal: result.signal,
      ms: Date.now() - started,
      pass: result.status === 0 && !/\bFAIL\b/.test(output),
      tail: output.trim().split("\n").slice(-8).join("\n"),
    };
    iteration.gates.push(item);
    if (!item.pass) failed += 1;
    if (!item.pass) break;
  }
  iteration.pass = iteration.gates.length === groups.length && iteration.gates.every((gate) => gate.pass);
  iterations.push(iteration);
  console.log(`[mixed-soak] iteration=${iteration.index} pass=${iteration.pass} failed=${failed}`);
  if (!iteration.pass) break;
}

const report = {
  version: 1,
  startedAt: new Date(startedAt).toISOString(),
  endedAt: new Date().toISOString(),
  requestedMinutes: minutes,
  groups,
  iterations,
  summary: {
    completedIterations: iterations.filter((item) => item.pass).length,
    failedGates: failed,
    elapsedMinutes: (Date.now() - startedAt) / 60000,
  },
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(`${out}\n${JSON.stringify(report.summary)}`);
process.exitCode = failed ? 1 : 0;
