#!/usr/bin/env bash
# ============================================================================
# 光屿 Lumen · Cloudflare 隧道守护
# ---------------------------------------------------------------------------
# 隧道断了自动重开（Cloudflare 偶尔会因为限流 / 网络抖动把连接掐掉）。
# 地址会变 —— 所以每次重开都把新地址写进 /opt/lumen/deploy/tunnel-url.txt，
# 并（如果配了）发一个 webhook 通知，群里的人能拿到新地址。
#
# 用法：
#   bash tunnel-keepalive.sh            # 前台跑（调试用）
#   nohup bash tunnel-keepalive.sh &    # 后台跑
# ============================================================================
set -uo pipefail

CF=${CF_BIN:-cloudflared}
ORIGIN=${TUNNEL_ORIGIN:-http://127.0.0.1:4199}
LOG=${TUNNEL_LOG:-/var/log/lumen/tunnel.log}
URL_FILE=${TUNNEL_URL_FILE:-/opt/lumen/deploy/tunnel-url.txt}
WEBHOOK=${TUNNEL_WEBHOOK:-}

mkdir -p "$(dirname "$LOG")" "$(dirname "$URL_FILE")"

log() { printf '%s [隧道] %s\n' "$(date '+%F %T')" "$*"; }

if ! command -v "$CF" >/dev/null; then
  log "找不到 $CF —— 先装：https://developers.cloudflare.com/cloudflare-one/connections/downloads/"
  exit 1
fi

attempt=0
while true; do
  attempt=$((attempt + 1))
  log "第 $attempt 次启动隧道 → $ORIGIN"
  : > "$LOG"
  "$CF" tunnel --url "$ORIGIN" --no-autoupdate >>"$LOG" 2>&1 &
  pid=$!

  # 等地址出现（最多 60 秒）
  url=""
  for i in $(seq 1 60); do
    sleep 1
    url=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$LOG" 2>/dev/null | head -1)
    [ -n "$url" ] && break
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
  done

  if [ -n "$url" ]; then
    echo "$url" > "$URL_FILE"
    log "地址就绪：$url"
    log "已写入 $URL_FILE"
    if [ -n "$WEBHOOK" ]; then
      curl -fsS -X POST "$WEBHOOK" \
        -H 'Content-Type: application/json' \
        -d "{\"text\":\"光屿 Lumen 新地址：$url\"}" >/dev/null 2>&1 || true
    fi
  else
    log "没拿到地址（可能被 Cloudflare 限流），30 秒后重试"
    kill "$pid" 2>/dev/null
  fi

  # 守着这个进程：它退出就重开
  while kill -0 "$pid" 2>/dev/null; do
    sleep 10
  done
  log "隧道进程退出了，10 秒后重连"
  sleep 10
done
