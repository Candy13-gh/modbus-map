#!/bin/bash
# Modbus Map —— 一键启动
# 双击本文件即可运行；首次会先装依赖。

cd "$(dirname "$0")" || exit 1

# 确保 Electron 在图形模式下启动
unset ELECTRON_RUN_AS_NODE

printf '\n  Modbus Map\n  ─────────────────────────────\n  %s\n\n' "$PWD"

# ---------- 1. 找 node ----------
NODE_BIN="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE_BIN" ]; then
  for p in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "$p" ]; then NODE_BIN="$p"; break; fi
  done
fi
if [ -z "$NODE_BIN" ]; then
  echo "  ✗ 找不到 node。先装一个："
  echo "      brew install node"
  echo ""
  read -r -p "  按回车关闭窗口..." _
  exit 1
fi

NPM_BIN="$(dirname "$NODE_BIN")/npm"
[ -x "$NPM_BIN" ] || NPM_BIN="$(command -v npm 2>/dev/null || true)"
export PATH="$(dirname "$NODE_BIN"):$PATH"

# ---------- 2. 检查依赖 ----------
ELECTRON_BIN="node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
if [ ! -x "$ELECTRON_BIN" ] || ! "$NODE_BIN" -e "require('saxes')" 2>/dev/null; then
  echo "  首次运行，正在安装依赖（约 100MB，只需一次）..."
  export electron_config_cache="$PWD/.electron-cache"
  if ! "$NODE_BIN" "$NPM_BIN" ci; then
    echo ""
    echo "  ✗ 依赖安装失败，检查一下网络后重试。"
    read -r -p "  按回车关闭窗口..." _
    exit 1
  fi
  echo ""
fi

# ---------- 3. 启动 ----------
echo "  启动中..."
"$NODE_BIN" scripts/start.js "$@"
code=$?

if [ $code -ne 0 ]; then
  echo ""
  echo "  ✗ 程序退出，代码 $code（上面有报错信息）"
  read -r -p "  按回车关闭窗口..." _
fi
exit $code
