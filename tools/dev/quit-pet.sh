#!/bin/bash
# quit-pet.sh — 兜底退出小羯桌宠（菜单栏图标被隐藏、鼠标穿透点不到右键时用）。
#
#   bash tools/quit-pet.sh          # 优雅退出：先 SIGTERM，等 3 秒不退再 SIGKILL
#   bash tools/quit-pet.sh --force  # 直接 SIGKILL
#
# 注意：只匹配本工作区的桌宠进程，不会误伤别的 Electron 应用。
# 背景：macOS 上 Electron GUI 进程会吞掉 SIGTERM（实测 15s 不退），
# 所以这里只给 2 秒宽限，之后直接 SIGKILL；状态已在正常操作时落盘，强杀安全。
set -u

FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

APP_PATTERN="小羯桌宠.app/Contents/MacOS/Electron"
DEV_PATTERN="apps/desktop/runtime/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
GATE_PATTERN="capricorn-electron-gate.js"

pids() {
  pgrep -f "$APP_PATTERN" 2>/dev/null
  pgrep -f "$DEV_PATTERN" 2>/dev/null
  pgrep -f "$GATE_PATTERN" 2>/dev/null
}

TARGETS=$(pids | sort -u)
if [ -z "$TARGETS" ]; then
  echo "没有正在运行的桌宠进程。"
  rm -f "$HOME/Library/Application Support/小羯桌宠/.instance.lock" 2>/dev/null
  exit 0
fi

echo "找到进程：$(echo "$TARGETS" | tr '\n' ' ')"
if [ "$FORCE" = "0" ]; then
  for p in $TARGETS; do kill "$p" 2>/dev/null; done
  for _ in 1 2; do
    sleep 1
    [ -z "$(pids | sort -u)" ] && break
  done
fi

LEFT=$(pids | sort -u)
if [ -n "$LEFT" ]; then
  echo "仍在运行，强制结束：$(echo "$LEFT" | tr '\n' ' ')"
  for p in $LEFT; do kill -9 "$p" 2>/dev/null; done
  sleep 1
fi

# 清掉实例锁，避免下次启动被残留 PID 挡住
rm -f "$HOME/Library/Application Support/小羯桌宠/.instance.lock" 2>/dev/null

LEFT=$(pids | sort -u)
if [ -z "$LEFT" ]; then
  echo "已全部退出。"
else
  echo "仍未退出（可能有权限限制）：$(echo "$LEFT" | tr '\n' ' ')"
  exit 1
fi
