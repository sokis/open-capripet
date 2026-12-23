// gate-log.js — 门禁日志与取证目录。行为与原先 main.js 内一致。
"use strict";
const fs = require("fs");
const path = require("path");
const { findRepoRoot } = require("./repo-root");
const { app } = require("electron");
const { shouldRotateLog } = require("./util");

const GATE_LOG = ".gate.log";
const MAX_LOG_BYTES = 8 * 1024 * 1024;
let rotatedThisRun = false;
// 开发态 __dirname 在 src；打包后是 *.app/Contents/Resources/app/src。
// 不能用 app.isPackaged：手工打包的可执行文件仍叫 Electron，它恒为 false。
const IN_BUNDLE = __dirname.includes(".app/Contents/");

function gateStamp() {
  const d = new Date();
  const p = (n, z = 2) => String(n).padStart(z, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const oh = p(Math.floor(Math.abs(off) / 60));
  const om = p(Math.abs(off) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}${sign}${oh}:${om}`;
}

// 每次进程内最多轮转一次：超限就把当前日志改名成 .1，交给 append 重新开新文件。
function rotateOnce(file) {
  if (rotatedThisRun) return;
  rotatedThisRun = true;
  try {
    if (shouldRotateLog(fs.statSync(file).size, MAX_LOG_BYTES)) {
      fs.renameSync(file, `${file}.1`);
    }
  } catch { /* 文件不存在/不可写也不影响运行 */ }
}

function gateLog(line) {
  const stamped = `${gateStamp()} ${line}`;
  const file = path.join(app.getPath("userData"), GATE_LOG);
  rotateOnce(file);
  try {
    fs.appendFileSync(file, stamped + "\n", "utf8");
  } catch { /* 日志不可写也不影响运行 */ }
  console.log(stamped);
}

function evidenceDir() {
  let dir;
  if (IN_BUNDLE) {
    dir = path.join(app.getPath("userData"), "evidence");
  } else {
    const repo = findRepoRoot(__dirname);
    dir = repo
      ? path.join(repo, "work", "evidence")
      : path.join(__dirname, "..", "..", "..", "..", "..", "work", "evidence");
  }
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 写不了就交给调用方报错 */ }
  return dir;
}

module.exports = { GATE_LOG, IN_BUNDLE, gateStamp, gateLog, evidenceDir };
