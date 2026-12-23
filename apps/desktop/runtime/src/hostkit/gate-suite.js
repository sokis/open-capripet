// gate-suite.js — 验收时才加载仓库里的门禁套件（apps/desktop/gates）。
//
// 门禁实现不属于生产 .app：apps/desktop/scripts/gate.mjs 启动 Electron 时把
// PET_GATE_ROOT 指向仓库的 apps/desktop/gates；没有这个变量时本模块返回 null，
// 生产进程不会 require 任何门禁文件，也不会因 --gate-* 参数改变启动路径。
"use strict";

const fs = require("fs");
const path = require("path");

function loadGateSuite(env = process.env) {
  const root = env.PET_GATE_ROOT;
  if (!root) return null;
  const registryPath = path.join(root, "registry.js");
  if (!fs.existsSync(registryPath)) return null;
  return require(registryPath);
}

module.exports = { loadGateSuite };
