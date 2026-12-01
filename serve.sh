#!/usr/bin/env bash
# 启动跑山计时（手机本机地址 http://127.0.0.1:8126）
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8126}"
HOST="${HOST:-127.0.0.1}"
echo "跑山计时 → http://$HOST:$PORT/"
exec node server.js
