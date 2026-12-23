// body/contracts.js — 运行时读取 Body 字段契约（BODY_FIELDS 等）的唯一入口。
// dev / test：直接 require @xpet/contracts/body（Node 24 原生 TS 类型擦除）。
// 打包后的 .app：没有 node_modules → 回退 dist/vendor/pet-body-contracts.cjs（core:vendor 生成）。
"use strict";
// @ts-nocheck — 被 require 的 TS 源文件是 ESM 声明；Node16 检查会报 TS1479，值形状由 tests/body/* 守。
try {
  // @ts-ignore — 被 require 的 TS 源文件是 ESM 声明（Node16 会报 TS1479）；运行时值形状由 tests/body/* 守。
  module.exports = require("@xpet/contracts/body");
} catch {
  module.exports = require("../../dist/vendor/pet-body-contracts.cjs");
}