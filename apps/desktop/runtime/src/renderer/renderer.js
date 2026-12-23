// renderer.js — 启动入口。实现在 runtime/ 的 ESM 模块里，boot/tick 在 index.js 与 loop.js 组装。
import { boot } from "./runtime/index.js";

boot();
