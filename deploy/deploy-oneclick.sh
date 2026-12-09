#!/usr/bin/env bash
# ============================================================================
# 光屿 Lumen · 国内云一键部署
# ---------------------------------------------------------------------------
# 一台机器同时干三件事：
#   ① 跑 Lumen 后端（Node ≥ 22.5，零依赖，不用 npm install）
#   ② 反向代理 + HTTPS（Caddy 自动签证书）
#   ③ 文件托管：APK / EXE 放 /srv/lumen/downloads，给群友下载
#
# 用法（服务器上）：
#   bash deploy-oneclick.sh <域名>            # 有域名：自动 HTTPS
#   bash deploy-oneclick.sh                   # 无域名：只能用 http://IP:4173
#
# 前置：
#   · 一台已开好的云服务器（Ubuntu 22.04 / Alibaba Cloud Linux / CentOS 7+）
#   · 代码已经传到服务器的 /opt/lumen
#   · 安全组放行 80 / 443（走域名）；无域名时额外放行 4173
#   · 域名 A 记录已指向这台机器（有域名的情况）
#
# 幂等：重复跑不会重置数据。
# ============================================================================
set -euo pipefail

APP_DIR=/opt/lumen
DATA_DIR=/var/lib/lumen
DOWNLOAD_DIR=/srv/lumen/downloads
PORT=4199
DOMAIN="${1:-}"

log() { printf '\033[36m[部署]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[注意]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[错误]\033[0m %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- 0. 检查
log "检查环境"
command -v curl >/dev/null || die "缺 curl，请先装：yum install -y curl 或 apt-get install -y curl"

if ! command -v node >/dev/null; then
  log "没装 Node —— 装一个 22.5+ 的 LTS"
  if command -v apt-get >/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  elif command -v yum >/dev/null; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    yum install -y nodejs
  else
    die "不知道你的包管理器，手动装 Node ≥ 22.5：https://nodejs.org"
  fi
fi
NODE_V=$(node -v)
NODE_MAJOR=$(echo "$NODE_V" | sed 's/^v//' | cut -d. -f1)
NODE_MINOR=$(echo "$NODE_V" | sed 's/^v//' | cut -d. -f2)
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  die "Node 版本 $NODE_V 太低 —— 需要 ≥ 22.5（要用内置的 node:sqlite）"
fi
log "Node $NODE_V ✓"

[ -d "$APP_DIR" ] || die "代码不在 $APP_DIR —— 先把仓库传上去（scp / git clone）"
[ -f "$APP_DIR/server.js" ] || die "$APP_DIR 里没有 server.js"

# ---------------------------------------------------------------- 1. 目录
log "准备目录"
mkdir -p "$DATA_DIR" "$DATA_DIR/uploads" "$DOWNLOAD_DIR"

# ---------------------------------------------------------------- 2. 环境变量
ENV_FILE="$APP_DIR/deploy/prod.env"
if [ ! -f "$ENV_FILE" ]; then
  log "生成环境变量文件"
  PII_KEY=$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  ADMIN_PHONE="${GUANGYU_ADMIN_PHONE:-}"
  cat > "$ENV_FILE" <<EOF
# 光屿 Lumen 生产环境（由 deploy-oneclick.sh 生成）
HOST=127.0.0.1
PORT=$PORT
GUANGYU_DATA=$DATA_DIR
GUANGYU_DEMO=off
GUANGYU_SECURE_COOKIE=$([ -n "$DOMAIN" ] && echo 1 || echo 0)
GUANGYU_TRUST_PROXY=1
GUANGYU_DEV_LIMITS=on
GUANGYU_WORKS_REVIEW=0
GUANGYU_ADMIN_PHONE=$ADMIN_PHONE
GUANGYU_ADMIN_PASSWORD=${GUANGYU_ADMIN_PASSWORD:-}
GUANGYU_PII_KEY=$PII_KEY
EOF
  chmod 600 "$ENV_FILE"
  warn "已生成 $ENV_FILE —— 记得填 GUANGYU_ADMIN_PASSWORD（留空就没有管理员）"
  warn "PII 密钥也记下来：丢了就解不开已存的实名信息"
else
  log "环境变量文件已存在，保留不动"
fi

# ---------------------------------------------------------------- 3. 依赖
log "安装 Caddy（反代 + HTTPS）"
if ! command -v caddy >/dev/null; then
  if command -v apt-get >/dev/null; then
    apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
    apt-get update && apt-get install -y caddy
  elif command -v yum >/dev/null; then
    yum install -y 'dnf-command(copr)' && dnf copr enable -y @caddy/caddy && dnf install -y caddy
  else
    warn "装不了 Caddy —— 手动装：https://caddyserver.com/download"
  fi
fi

# ---------------------------------------------------------------- 4. systemd
log "配置 systemd"
cat > /etc/systemd/system/lumen.service <<EOF
[Unit]
Description=光屿 Lumen
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
# 数据目录归它自己
StateDirectory=lumen

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable lumen >/dev/null 2>&1 || true
systemctl restart lumen
sleep 3

# 健康检查
if command -v curl >/dev/null; then
  for i in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
      log "服务起来了 ✓"
      break
    fi
    sleep 1
  done
fi

# ---------------------------------------------------------------- 5. Caddy
log "配置反代"
if [ -n "$DOMAIN" ]; then
  cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode zstd gzip

	# 真实客户端 IP 交给后端（服务端设了 GUANGYU_TRUST_PROXY=1）
	header_up X-Forwarded-For {http.request.remote.host}
	header_up X-Real-IP {http.request.remote.host}
	header_up X-Forwarded-Proto {scheme}

	# 不要改写 Host：后端的来源校验依赖它
	request_body {
		max_size 110MB
	}

	# 安装包下载：走静态目录，不进后端
	handle /downloads/* {
		root * /srv/lumen
		file_server browse
	}

	handle {
		reverse_proxy 127.0.0.1:$PORT {
			flush_interval -1
		}
	}
}
EOF
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
  PUBLIC_URL="https://$DOMAIN"
else
  # 没有域名：直接用 IP + 端口。手机端允许明文 HTTP（清单里已开 usesCleartextTraffic）
  cat > /etc/caddy/Caddyfile <<EOF
:80 {
	encode zstd gzip
	header_up X-Forwarded-For {http.request.remote.host}
	header_up X-Real-IP {http.request.remote.host}
	request_body {
		max_size 110MB
	}
	handle /downloads/* {
		root * /srv/lumen
		file_server browse
	}
	handle {
		reverse_proxy 127.0.0.1:$PORT {
			flush_interval -1
		}
	}
}
EOF
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
  IP=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
  PUBLIC_URL="http://$IP:$PORT"
  warn "没有域名，只能用 http://$IP:$PORT —— 明文 HTTP，国内云上建议之后备案域名再上 HTTPS"
fi

# ---------------------------------------------------------------- 6. 收尾
echo
log "部署完成"
echo
echo "  应用地址：  $PUBLIC_URL"
echo "  下载目录：  $DOWNLOAD_DIR（放进去就是 $PUBLIC_URL/downloads/xxx.apk）"
echo "  数据目录：  $DATA_DIR（备份这个目录 + $DATA_DIR/app.db）"
echo "  环境变量：  $ENV_FILE"
echo "  管理员口令：$ENV_FILE 里的 GUANGYU_ADMIN_PASSWORD（现在多半是空的 —— 去填上，然后 systemctl restart lumen）"
echo
echo "  把 APK / EXE 传上去："
echo "    scp 光屿Lumen-*.apk  root@$IP:$DOWNLOAD_DIR/"
echo "    scp 光屿Lumen-Setup-*.exe root@$IP:$DOWNLOAD_DIR/"
echo
echo "  下载链接就是：$PUBLIC_URL/downloads/文件名"
