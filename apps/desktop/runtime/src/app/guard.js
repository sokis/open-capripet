// app/guard.js — 跨 userData 的单实例守卫（从 main.js 迁出，行为不变）。
"use strict";

function createGuardApi(deps) {
  const { app, os, path, fs } = deps;

// ---------- 应用生命周期 ----------
// 跨 userData 的实例守卫：requestSingleInstanceLock 只按 userData 隔离，
// 换个数据目录跑同一个 main.js 就能再开一只羊（另一会话用 /tmp/capricorn-solid-gate
// 就这么干过，桌面上出现两只、谁都退不掉）。这里用固定锁文件 + PID 存活检测兜住。
// 门禁实例（--gate-*）不参与，便于并行验证。
const GUARD_FILE = (() => {
  try { return deps.path.join(deps.app.getPath("appData"), "小羯桌宠", ".instance.lock"); }
  catch { return deps.path.join(deps.os.tmpdir(), "capricorn-pet.instance.lock"); }
})();

function guardInstance() {
  if (process.argv.some((a) => a.startsWith("--gate"))) return true;
  try {
    const pid = Number(String(deps.fs.readFileSync(GUARD_FILE, "utf8")).trim().split(/\s+/)[0]);
    if (pid && pid !== process.pid) {
      try { process.kill(pid, 0); return false; } catch { /* 旧实例已退出，接管锁 */ }
    }
  } catch { /* 首次运行没有锁文件 */ }
  try {
    deps.fs.mkdirSync(deps.path.dirname(GUARD_FILE), { recursive: true });
    deps.fs.writeFileSync(GUARD_FILE, `${process.pid}`, "utf8");
  } catch { /* 写不了锁不该阻止启动 */ }
  return true;
}

function releaseGuard() {
  try {
    const pid = Number(String(deps.fs.readFileSync(GUARD_FILE, "utf8")).trim());
    if (pid === process.pid) deps.fs.unlinkSync(GUARD_FILE);
  } catch { /* ignore */ }
}

  return { guardInstance, releaseGuard };
}

module.exports = { createGuardApi };
