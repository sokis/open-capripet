// runtime.js — 门禁在仓库里，但必须复用「正在运行的 .app」的运行时模块实例。
//
// 不能写 require("../runtime/src/...")：那会加载仓库里的另一份运行时，与宿主
// 模块缓存分离（例如 notify._setTransport 的注入不会影响宿主的通知调用）。
// 宿主 main.js 在加载门禁后把自身 src 目录写入 PET_RUNTIME_ROOT。
"use strict";

const path = require("path");

function runtimeRequire(rel) {
  const root = process.env.PET_RUNTIME_ROOT;
  if (!root) throw new Error("PET_RUNTIME_ROOT 未设置；请经 apps/desktop/scripts/gate.mjs 运行门禁");
  return require(path.join(root, rel));
}

module.exports = { runtimeRequire };
