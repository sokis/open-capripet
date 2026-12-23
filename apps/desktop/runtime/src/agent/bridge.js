// agent/bridge.js — 本机 Unix socket（Windows named pipe）桥。
// 行协议、单连接单请求、64KB 上限；处理超时返回 E_AGENT_TIMEOUT。
"use strict";
const fs = require("fs");
const net = require("net");
const path = require("path");

const MAX_REQUEST_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 65000;

function createBridge(opts) {
  // opts: { socketPath, handler, log, timeoutMs }
  const socketPath = opts.socketPath;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const log = opts.log || (() => {});
  let server = null;

  const isWin = process.platform === "win32";

  function cleanupFile() {
    if (isWin) return;
    try { fs.unlinkSync(socketPath); } catch { /* 本来就不存在 */ }
  }

  function start() {
    if (server) return Promise.resolve();
    if (!isWin) {
      try { fs.mkdirSync(path.dirname(socketPath), { recursive: true }); } catch { /* ignore */ }
      // 上次异常退出留下的 socket 文件先清掉，否则 listen 会 EADDRINUSE。
      cleanupFile();
    }
    const srv = net.createServer((sock) => {
      let buf = "";
      let finished = false;
      let timer = null;
      const finish = (payload) => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        try { sock.write(`${JSON.stringify(payload)}\n`); } catch { /* 对端已断 */ }
        try { sock.end(); } catch { /* ignore */ }
      };
      // 超时覆盖「解析 + 处理」全过程：处理挂住时客户端必须拿到明确错误，而不是一直等。
      timer = setTimeout(() => {
        finish({ ok: false, code: "E_AGENT_TIMEOUT", message: "宿主处理超时" });
      }, timeoutMs);
      if (timer.unref) timer.unref();

      sock.on("data", (chunk) => {
        if (finished) return;
        buf += chunk.toString("utf8");
        if (buf.length > MAX_REQUEST_BYTES) {
          finish({ ok: false, code: "E_ARGS", message: "请求过大（上限 64KB）" });
          return;
        }
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        let req;
        try {
          req = JSON.parse(line);
        } catch {
          finish({ ok: false, code: "E_ARGS", message: "请求不是合法 JSON" });
          return;
        }
        Promise.resolve()
          .then(() => opts.handler(req))
          .then((res) => finish(res && typeof res === "object"
            ? res
            : { ok: false, code: "E_INTERNAL", message: "空响应" }))
          .catch((e) => finish({ ok: false, code: "E_INTERNAL", message: e && e.message ? e.message : String(e) }));
      });
      sock.on("error", () => { try { sock.destroy(); } catch { /* ignore */ } });
    });
    srv.on("error", (e) => log(`[agent] socket 错误：${e.message}`));
    return new Promise((resolve, reject) => {
      srv.listen(socketPath, () => {
        if (!isWin) {
          try { fs.chmodSync(socketPath, 0o600); } catch { /* 权限收紧失败不阻断 */ }
        }
        server = srv;
        resolve();
      });
      srv.once("error", reject);
    });
  }

  function stop() {
    if (server) {
      try { server.close(); } catch { /* ignore */ }
      server = null;
    }
    cleanupFile();
  }

  return { start, stop, path: socketPath, get running() { return !!server; } };
}

module.exports = { createBridge, MAX_REQUEST_BYTES, DEFAULT_TIMEOUT_MS };
