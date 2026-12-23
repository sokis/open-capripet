// gates/context.js — 门禁模块共享的宿主上下文。
//
// main.js 在启动时注入一次；各门禁文件通过 gateCtx() 读取。字段用 getter 注入
// 运行时才初始化的对象（win / packHost / assistant / pluginManager），门禁执行时
// 早已就绪，不会碰到 TDZ。这是为了把门禁从 main.js 搬出去，而不是给内核加抽象。
"use strict";

let ctx = null;

function setGateContext(next) {
  ctx = next || null;
}

function gateCtx() {
  if (!ctx) throw new Error("gate context not set");
  return ctx;
}

module.exports = { setGateContext, gateCtx };
