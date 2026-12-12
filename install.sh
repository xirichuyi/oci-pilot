#!/usr/bin/env bash
# OCI Pilot 一键安装（Docker）
#
#   安装：  curl -fsSL https://raw.githubusercontent.com/xirichuyi/oci-pilot/main/install.sh | bash
#   升级：  curl -fsSL https://raw.githubusercontent.com/xirichuyi/oci-pilot/main/install.sh | bash -s -- upgrade
#   状态：  ... | bash -s -- status
#   卸载：  ... | bash -s -- uninstall          （保留数据；加 --purge 连数据一起删除）
#
# 可选环境变量：
#   OCI_PILOT_DIR=/opt/oci-pilot       安装目录（数据在 <目录>/data）
#   OCI_PILOT_PORT=8088                面板端口
#   OCI_PILOT_BIND=0.0.0.0             监听地址；只给本机反向代理用时设为 127.0.0.1
#   OCI_PILOT_EDITION=lite             lite 精简版 / full 完整版
#   OCI_PILOT_IMAGE=ghcr.io/xirichuyi/oci-pilot:latest
#   OCI_PILOT_DOCKER_MIRROR=Aliyun     国内服务器安装 Docker 时使用的镜像源（Aliyun / AzureChinaCloud）
set -euo pipefail

DIR="${OCI_PILOT_DIR:-/opt/oci-pilot}"
PORT="${OCI_PILOT_PORT:-8088}"
BIND="${OCI_PILOT_BIND:-0.0.0.0}"
EDITION="${OCI_PILOT_EDITION:-lite}"
IMAGE="${OCI_PILOT_IMAGE:-ghcr.io/xirichuyi/oci-pilot:latest}"
MIRROR="${OCI_PILOT_DOCKER_MIRROR:-}"

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || die "请用 root 运行，或先安装 sudo"
  SUDO="sudo"
fi

compose() { $SUDO docker compose -f "$DIR/docker-compose.yml" "$@"; }

check_platform() {
  [ "$(uname -s)" = "Linux" ] || die "只支持 Linux 服务器"
  case "$(uname -m)" in
    x86_64|amd64|aarch64|arm64) ;;
    *) die "不支持的 CPU 架构：$(uname -m)（支持 x86_64 和 ARM64）" ;;
  esac
  case "$PORT" in ''|*[!0-9]*) die "OCI_PILOT_PORT 必须是数字" ;; esac
  case "$EDITION" in lite|full) ;; *) die "OCI_PILOT_EDITION 只能是 lite 或 full" ;; esac
  case "$BIND" in *[!0-9.]*|'') die "OCI_PILOT_BIND 必须是 IPv4 地址，例如 0.0.0.0 或 127.0.0.1" ;; esac
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    say "没有检测到 Docker，正在用官方脚本安装…"
    command -v curl >/dev/null 2>&1 || die "缺少 curl，请先安装 curl"
    if [ -n "$MIRROR" ]; then
      curl -fsSL https://get.docker.com | $SUDO sh -s -- --mirror "$MIRROR"
    else
      curl -fsSL https://get.docker.com | $SUDO sh
    fi
  fi
  if command -v systemctl >/dev/null 2>&1; then
    $SUDO systemctl enable --now docker >/dev/null 2>&1 || true
  fi
  $SUDO docker info >/dev/null 2>&1 || die "Docker 没有在运行，请检查：systemctl status docker"
  if ! $SUDO docker compose version >/dev/null 2>&1; then
    say "正在安装 Docker Compose 插件…"
    if command -v apt-get >/dev/null 2>&1; then
      $SUDO apt-get update -qq && $SUDO apt-get install -y -qq docker-compose-plugin
    elif command -v dnf >/dev/null 2>&1; then
      $SUDO dnf install -y -q docker-compose-plugin
    elif command -v yum >/dev/null 2>&1; then
      $SUDO yum install -y -q docker-compose-plugin
    fi
    $SUDO docker compose version >/dev/null 2>&1 || die "无法安装 Docker Compose 插件，请手动安装后重试"
  fi
  ok "Docker $($SUDO docker version --format '{{.Server.Version}}' 2>/dev/null || echo '')，Compose 就绪"
}

port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$PORT\$"
  else
    return 1
  fi
}

write_compose() {
  $SUDO mkdir -p "$DIR/data"
  if [ -f "$DIR/docker-compose.yml" ]; then
    ok "沿用已有的 $DIR/docker-compose.yml"
    return
  fi
  $SUDO tee "$DIR/docker-compose.yml" >/dev/null <<EOF
# OCI Pilot（由 install.sh 生成，可以按需修改后执行 docker compose up -d）
services:
  oci-pilot:
    image: $IMAGE
    container_name: oci-pilot
    restart: unless-stopped
    init: true
    ports:
      - "$BIND:$PORT:8088"
    volumes:
      - ./data:/app/data
    environment:
      OCI_PILOT_EDITION: $EDITION
      TZ: ${TZ:-Asia/Shanghai}
EOF
  ok "已生成 $DIR/docker-compose.yml"
}

wait_ready() {
  say "等待面板启动…"
  for _ in $(seq 1 30); do
    if curl -fsS -m 3 "http://127.0.0.1:$PORT/api/auth/status" >/dev/null 2>&1; then
      ok "面板已启动"
      return 0
    fi
    sleep 2
  done
  warn "60 秒内没有等到面板响应，查看日志：docker compose -f $DIR/docker-compose.yml logs --tail 50"
  return 1
}

print_access() {
  local ip
  if [ "$BIND" = "127.0.0.1" ]; then
    echo
    printf '\033[1;32m安装完成！\033[0m 面板只监听本机：\033[1mhttp://127.0.0.1:%s\033[0m\n' "$PORT"
    echo "  - 通过反向代理（Caddy / Nginx / Cloudflare Tunnel）或 SSH 隧道访问：ssh -L $PORT:127.0.0.1:$PORT 用户@服务器"
    echo "  - 首次打开先设置登录密码；数据目录：$DIR/data"
    return
  fi
  ip="$(curl -fsS4 -m 5 https://api.ipify.org 2>/dev/null || true)"
  [ -n "$ip" ] || ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  [ -n "$ip" ] || ip="服务器IP"
  echo
  printf '\033[1;32m安装完成！\033[0m 浏览器打开：\033[1mhttp://%s:%s\033[0m\n' "$ip" "$PORT"
  echo "  - 首次打开先设置登录密码，然后在「租户账号 → 导入账号」导入云账号"
  echo "  - 打不开时，检查服务器防火墙和云厂商安全组是否放行了 TCP $PORT 端口"
  echo "  - 数据目录：$DIR/data（账号、主密钥、每日备份都在这里，迁移时整个目录拷走）"
  echo "  - 忘记密码：docker exec oci-pilot oci-pilot reset-password"
  echo "  - 升级：curl -fsSL https://raw.githubusercontent.com/xirichuyi/oci-pilot/main/install.sh | bash -s -- upgrade"
}

do_install() {
  check_platform
  ensure_docker
  if [ ! -f "$DIR/docker-compose.yml" ] && port_in_use; then
    die "端口 $PORT 已被占用，换一个端口：OCI_PILOT_PORT=8090 bash install.sh"
  fi
  write_compose
  say "拉取镜像并启动…"
  compose pull
  compose up -d
  wait_ready || true
  print_access
}

do_upgrade() {
  [ -f "$DIR/docker-compose.yml" ] || die "没有找到 $DIR/docker-compose.yml，请先安装"
  say "升级前备份数据…"
  $SUDO docker exec oci-pilot oci-pilot backup 2>/dev/null || warn "备份跳过（容器未运行）"
  compose pull
  compose up -d
  wait_ready || true
  ok "升级完成"
}

do_status() {
  [ -f "$DIR/docker-compose.yml" ] || die "没有找到 $DIR/docker-compose.yml"
  compose ps
}

do_uninstall() {
  [ -f "$DIR/docker-compose.yml" ] || die "没有找到 $DIR/docker-compose.yml"
  compose down
  if [ "${1:-}" = "--purge" ]; then
    local answer=""
    # No terminal (e.g. run from cron): never delete without an explicit "yes".
    { read -r -p "确认删除 $DIR（包括所有账号配置和主密钥，无法恢复）？输入 yes 确认：" answer </dev/tty; } 2>/dev/null || true
    if [ "$answer" = "yes" ]; then
      $SUDO rm -rf "$DIR"
      ok "已删除 $DIR"
    else
      warn "没有删除数据，仍保留在 $DIR"
    fi
  else
    ok "已停止并移除容器，数据保留在 $DIR/data"
  fi
}

case "${1:-install}" in
  install)   do_install ;;
  upgrade)   do_upgrade ;;
  status)    do_status ;;
  uninstall) shift; do_uninstall "${1:-}" ;;
  *) die "用法：install.sh [install|upgrade|status|uninstall [--purge]]" ;;
esac
