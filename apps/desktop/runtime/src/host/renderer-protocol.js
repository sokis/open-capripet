// host/renderer-protocol.js — 用特权协议加载宠物渲染器，让 ESM import 能跑。
// Electron 的 loadFile 走 file://；Chromium 把 file:// 模块导入当成跨源 CORS，会直接拦下。
// xpet:// 与已有的 petpack:// 一样登记为 standard/secure/cors/fetch，只提供 runtime 根内的文件
// （手写 src/ 与生成物 dist/vendor/）。
"use strict";

const fs = require("fs");
const path = require("path");
const { protocol } = require("electron");

const SCHEME = "xpet";
const HOST = "app";
const APP_ROOT = path.resolve(__dirname, "..", "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

let registered = false;

function headers(type) {
  return {
    "content-type": type,
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
  };
}

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
}

function resolveInside(root, rel) {
  const abs = path.resolve(root, rel);
  const rootAbs = path.resolve(root);
  const prefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
  if (abs !== rootAbs && !abs.startsWith(prefix)) return null;
  return abs;
}

function handle(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return new Response("bad url", { status: 400 });
  }
  if (url.hostname !== HOST) return new Response("not found", { status: 404 });
  let rel;
  try {
    rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  } catch {
    return new Response("bad path", { status: 400 });
  }
  if (!rel || rel.split(/[\\/]/).includes("..")) return new Response("not found", { status: 404 });
  const abs = resolveInside(APP_ROOT, rel);
  if (!abs) return new Response("not found", { status: 404 });
  try {
    if (!fs.statSync(abs).isFile()) return new Response("not found", { status: 404 });
    const type = mimeFor(abs);
    if (request.method === "HEAD") return new Response(null, { status: 200, headers: headers(type) });
    return new Response(fs.readFileSync(abs), { headers: headers(type) });
  } catch {
    return new Response("not found", { status: 404 });
  }
}

function registerRendererProtocol() {
  if (registered) return;
  registered = true;
  protocol.handle(SCHEME, handle);
}

function rendererIndexURL(isGateRun) {
  const url = `${SCHEME}://${HOST}/src/renderer/index.html`;
  return isGateRun ? `${url}?gate=1` : url;
}

module.exports = { registerRendererProtocol, rendererIndexURL, SCHEME, HOST };
