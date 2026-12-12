#!/usr/bin/env bash
# OCI Pilot 一键安装（Docker）
#
#   安装：  curl -fsSL https://raw.githubusercontent.com/xirichuyi/oci-pilot/main/install.sh | bash
#   升级：  curl -fsSL https://raw.githubusercontent.com/xirichuyi/oci-pilot/main/install.sh | bash -s -- upgrade
#
# 安装后脚本会保存在 <安装目录>/oci-pilot.sh，以后可以直接用：
#   bash /opt/oci-pilot/oci-pilot.sh upgrade            升级到最新正式版（失败自动回滚）
#   bash /opt/oci-pilot/oci-pilot.sh status             查看运行状态、版本、自动升级
#   bash /opt/oci-pilot/oci-pilot.sh auto-upgrade on    开启每天凌晨自动升级（off 关闭）
#   bash /opt/oci-pilot/oci-pilot.sh uninstall          卸载（保留数据；加 --purge 连数据一起删除）
#
# 可选环境变量：
#   OCI_PILOT_DIR=/opt/oci-pilot       安装目录（数据在 <目录>/data）
#   OCI_PILOT_PORT=8088                面板端口
#   OCI_PILOT_BIND=0.0.0.0             监听地址；只给本机反向代理用时设为 127.0.0.1
#   OCI_PILOT_EDITION=lite             lite 精简版 / full 完整版
#   OCI_PILOT_AUTO_UPGRADE=0           1 = 安装时就开启自动升级（也可以之后在面板里开）
#   OCI_PILOT_IMAGE=ghcr.io/xirichuyi/oci-pilot:latest
#   OCI_PILOT_DOCKER_MIRROR=Aliyun     国内服务器安装 Docker 时使用的镜像源（Aliyun / AzureChinaCloud）
set -euo pipefail

DIR="${OCI_PILOT_DIR:-/opt/oci-pilot}"
# Run as <dir>/oci-pilot.sh: that copy manages the install it sits in.
if [ -z "${OCI_PILOT_DIR:-}" ] && [ -f "${BASH_SOURCE[0]:-}" ] && [ "$(basename "${BASH_SOURCE[0]}")" = "oci-pilot.sh" ]; then
  _self_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  [ -f "$_self_dir/docker-compose.yml" ] && DIR="$_self_dir"
fi
PORT="${OCI_PILOT_PORT:-8088}"
BIND="${OCI_PILOT_BIND:-0.0.0.0}"
EDITION="${OCI_PILOT_EDITION:-lite}"
IMAGE="${OCI_PILOT_IMAGE:-ghcr.io/xirichuyi/oci-pilot:latest}"
MIRROR="${OCI_PILOT_DOCKER_MIRROR:-}"
AUTO="${OCI_PILOT_AUTO_UPGRADE:-0}"
SCRIPT_URL="https://raw.githubusercontent.com/xirichuyi/oci-pilot/main/install.sh"
HELPER_VERSION=1
CONTAINER=oci-pilot
UNIT=oci-pilot-upgrade
UPD="$DIR/data/updater"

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
need_installed() { [ -f "$DIR/docker-compose.yml" ] || die "没有找到 $DIR/docker-compose.yml，请先安装（或用 OCI_PILOT_DIR 指定安装目录）"; }
has_systemd() { command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; }

check_dir() {
  case "$DIR" in /*) ;; *) die "OCI_PILOT_DIR 必须是绝对路径" ;; esac
  case "$DIR" in *[!A-Za-z0-9._/-]*) die "OCI_PILOT_DIR 只能包含字母、数字和 . _ - /" ;; esac
}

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
    container_name: $CONTAINER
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

# Ready = the container runs the expected image and answers inside itself (port-independent).
wait_ready() {
  local want="${1:-}" i
  for i in $(seq 1 "${OCI_PILOT_READY_TRIES:-45}"); do
    if [ -z "$want" ] || [ "$($SUDO docker inspect -f '{{.Image}}' $CONTAINER 2>/dev/null)" = "$want" ]; then
      if $SUDO docker exec $CONTAINER curl -fsS -m 3 http://127.0.0.1:8088/api/auth/status >/dev/null 2>&1; then
        return 0
      fi
    fi
    sleep 2
  done
  return 1
}

panel_version() { { $SUDO docker exec $CONTAINER oci-pilot --version 2>/dev/null | awk '{print $2}'; } || true; }
image_of_compose() { { compose config --images 2>/dev/null | head -1; } || true; }

# ---------- host-side upgrade helper ----------
# The panel cannot upgrade its own container. It writes files into data/updater/ and these
# systemd units act on them: a path unit for "upgrade now", a daily timer for auto-upgrade.

json_get() { { sed -n "s/.*\"$2\": *\"\{0,1\}\([^\",}]*\).*/\1/p" "$1" 2>/dev/null | head -1; } || true; }

write_state() {
  local result="$1" msg="${2//\"/\'}" installed now
  $SUDO mkdir -p "$UPD"
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  installed="$(json_get "$UPD/state.json" installed_at)"
  [ -n "$installed" ] || installed="$now"
  printf '{\n  "helper_version": %s,\n  "installed_at": "%s",\n  "last_run": "%s",\n  "last_result": "%s",\n  "message": "%s"\n}\n' \
    "$HELPER_VERSION" "$installed" "$now" "$result" "$msg" | $SUDO tee "$UPD/state.json.tmp" >/dev/null
  $SUDO mv "$UPD/state.json.tmp" "$UPD/state.json"
}

set_auto() {
  $SUDO mkdir -p "$UPD"
  printf '{\n  "auto": %s\n}\n' "$1" | $SUDO tee "$UPD/config.json.tmp" >/dev/null
  $SUDO mv "$UPD/config.json.tmp" "$UPD/config.json"
}

auto_enabled() { grep -Eq '"auto": *true' "$UPD/config.json" 2>/dev/null; }

# Keep a copy of this script in the install dir for the helper and later commands.
save_script() {
  local src="${BASH_SOURCE[0]:-}" tmp="$DIR/oci-pilot.sh.tmp"
  if [ -n "$src" ] && [ -f "$src" ] && grep -q "OCI Pilot 一键安装" "$src"; then
    [ "$(readlink -f "$src")" = "$(readlink -f "$DIR/oci-pilot.sh" 2>/dev/null)" ] && return 0
    $SUDO cp "$src" "$tmp"
  else
    curl -fsSL "$SCRIPT_URL" | $SUDO tee "$tmp" >/dev/null || { warn "无法下载管理脚本"; return 1; }
  fi
  bash -n "$tmp" && grep -q "helper-run" "$tmp" || { $SUDO rm -f "$tmp"; warn "管理脚本校验失败"; return 1; }
  $SUDO chmod 755 "$tmp"
  $SUDO mv "$tmp" "$DIR/oci-pilot.sh"
}

install_helper() {
  if ! has_systemd; then
    warn "没有 systemd：跳过升级助手（面板里的一键升级和自动升级不可用，可以手动执行 upgrade）"
    return 0
  fi
  save_script || return 0
  $SUDO tee /etc/systemd/system/$UNIT.service >/dev/null <<EOF
[Unit]
Description=OCI Pilot 升级助手
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=OCI_PILOT_DIR=$DIR
ExecStart=/bin/bash $DIR/oci-pilot.sh helper-run
TimeoutStartSec=900
EOF
  $SUDO tee /etc/systemd/system/$UNIT.path >/dev/null <<EOF
[Unit]
Description=OCI Pilot 面板发起的升级请求

[Path]
PathExists=$UPD/request
Unit=$UNIT.service

[Install]
WantedBy=multi-user.target
EOF
  $SUDO tee /etc/systemd/system/$UNIT.timer >/dev/null <<EOF
[Unit]
Description=OCI Pilot 每日自动升级检查（是否升级由面板里的开关决定）

[Timer]
OnCalendar=*-*-* 04:00:00
RandomizedDelaySec=3600
Persistent=true

[Install]
WantedBy=timers.target
EOF
  $SUDO mkdir -p "$UPD"
  [ -f "$UPD/config.json" ] || set_auto "$([ "$AUTO" = "1" ] && echo true || echo false)"
  [ -f "$UPD/state.json" ] || write_state "installed" "升级助手已安装"
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable --now $UNIT.path $UNIT.timer >/dev/null 2>&1 || { warn "升级助手启用失败"; return 0; }
  ok "升级助手已就绪（面板「系统设置 → 版本与更新」可一键升级、开关自动升级）"
}

remove_helper() {
  has_systemd || return 0
  $SUDO systemctl disable --now $UNIT.path $UNIT.timer >/dev/null 2>&1 || true
  $SUDO rm -f /etc/systemd/system/$UNIT.service /etc/systemd/system/$UNIT.path /etc/systemd/system/$UNIT.timer
  $SUDO systemctl daemon-reload
  $SUDO rm -f "$DIR/oci-pilot.sh"
}

# Pull the image; if it differs from what runs, back up, switch, verify, roll back on failure.
# Returns 0 upgraded, 10 already newest, 20 rolled back, 1 failed. Sets RESULT_MSG.
RESULT_MSG=""
upgrade_core() {
  local img running new before after
  img="$(image_of_compose)"
  [ -n "$img" ] || { RESULT_MSG="读取 docker-compose.yml 失败"; return 1; }
  running="$($SUDO docker inspect -f '{{.Image}}' $CONTAINER 2>/dev/null || true)"
  before="$(panel_version)"
  say "拉取最新镜像 $img …"
  if ! compose pull -q; then
    RESULT_MSG="拉取镜像失败（检查网络或镜像地址）"
    return 1
  fi
  new="$($SUDO docker image inspect -f '{{.Id}}' "$img" 2>/dev/null || true)"
  if [ -n "$running" ] && [ "$new" = "$running" ]; then
    compose up -d >/dev/null 2>&1 || true
    RESULT_MSG="已经是最新版本 v${before:-?}"
    return 10
  fi
  if [ -n "$running" ]; then
    say "升级前备份数据…"
    $SUDO docker exec $CONTAINER oci-pilot backup >/dev/null 2>&1 || warn "备份跳过（容器未运行）"
  fi
  say "切换到新版本…"
  compose up -d
  if wait_ready "$new"; then
    after="$(panel_version)"
    [ -n "$running" ] && $SUDO docker rmi "$running" >/dev/null 2>&1 || true
    if [ -n "$before" ] && [ "$before" = "$after" ]; then
      RESULT_MSG="已更新到 v${after} 的最新构建"
    else
      RESULT_MSG="已升级：v${before:-?} → v${after:-?}"
    fi
    return 0
  fi
  if [ -n "$running" ]; then
    warn "新版本没有正常启动，回滚到原来的版本…"
    $SUDO docker tag "$running" "$img"
    compose up -d
    if wait_ready "$running"; then
      RESULT_MSG="新版本启动失败，已自动回滚到 v${before:-?}"
      return 20
    fi
  fi
  RESULT_MSG="升级失败，面板没有正常启动：docker compose -f $DIR/docker-compose.yml logs --tail 50"
  return 1
}

result_name() { case "$1" in 0) echo upgraded ;; 10) echo up_to_date ;; 20) echo rolled_back ;; *) echo failed ;; esac; }

# Fetch the newest script after a successful run so fixes reach existing installs.
self_update() {
  local tmp="$DIR/oci-pilot.sh.new"
  curl -fsSL -m 30 "$SCRIPT_URL" -o "$tmp" 2>/dev/null || { rm -f "$tmp"; return 0; }
  if bash -n "$tmp" && grep -q "helper-run" "$tmp" && ! cmp -s "$tmp" "$DIR/oci-pilot.sh"; then
    chmod 755 "$tmp" && mv "$tmp" "$DIR/oci-pilot.sh"
    OCI_PILOT_DIR="$DIR" bash "$DIR/oci-pilot.sh" install-helper >/dev/null 2>&1 || true
  else
    rm -f "$tmp"
  fi
}

# Run by systemd: the panel asked for an upgrade, or the nightly timer fired.
helper_run() {
  need_installed
  local why rc=0
  if [ -f "$UPD/request" ]; then
    rm -f "$UPD/request"
    why="面板请求"
  elif auto_enabled; then
    why="自动升级"
  else
    exit 0
  fi
  write_state "running" "正在升级（$why）…"
  upgrade_core || rc=$?
  write_state "$(result_name $rc)" "$RESULT_MSG（$why）"
  echo "$RESULT_MSG（$why）"
  [ "$rc" -eq 0 ] || [ "$rc" -eq 10 ] && self_update
  exit 0
}

# ---------- commands ----------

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
  echo "  - 升级：面板「系统设置 → 版本与更新」一键升级，或 bash $DIR/oci-pilot.sh upgrade"
  echo "  - 忘记密码：docker exec $CONTAINER oci-pilot reset-password"
}

do_install() {
  check_dir
  check_platform
  ensure_docker
  if [ ! -f "$DIR/docker-compose.yml" ] && port_in_use; then
    die "端口 $PORT 已被占用，换一个端口：OCI_PILOT_PORT=8090 bash install.sh"
  fi
  write_compose
  say "拉取镜像并启动…"
  compose pull
  compose up -d
  say "等待面板启动…"
  if wait_ready; then ok "面板已启动（v$(panel_version)）"; else warn "90 秒内没有等到面板响应，查看日志：docker compose -f $DIR/docker-compose.yml logs --tail 50"; fi
  install_helper
  print_access
}

do_upgrade() {
  check_dir
  need_installed
  ensure_docker
  install_helper
  local rc=0
  upgrade_core || rc=$?
  has_systemd && [ -f "$UPD/state.json" ] && write_state "$(result_name $rc)" "$RESULT_MSG（命令行）"
  case "$rc" in
    0|10) ok "$RESULT_MSG" ;;
    20) warn "$RESULT_MSG"; exit 1 ;;
    *) die "$RESULT_MSG" ;;
  esac
}

do_status() {
  need_installed
  compose ps || warn "无法获取容器状态（Docker 是否在运行？systemctl status docker）"
  echo
  local ver
  ver="$(panel_version)"
  [ -n "$ver" ] && ver="v$ver" || ver="未运行"
  echo "面板版本：$ver    镜像：$(image_of_compose)"
  if [ -f "$UPD/state.json" ] && has_systemd; then
    echo "升级助手：已安装    自动升级：$(auto_enabled && echo 开启（每天 04:00–05:00） || echo 关闭)"
    echo "上次运行：$(json_get "$UPD/state.json" last_run)  $(json_get "$UPD/state.json" message)"
  else
    echo "升级助手：未安装（运行 upgrade 会自动装上）"
  fi
}

do_auto() {
  need_installed
  case "${1:-}" in
    on)  set_auto true;  ok "已开启自动升级：每天 04:00–05:00 检查并升级到最新正式版（失败自动回滚）" ;;
    off) set_auto false; ok "已关闭自动升级" ;;
    *) die "用法：oci-pilot.sh auto-upgrade on|off" ;;
  esac
  [ -f "$UPD/state.json" ] || warn "升级助手还没安装，先运行一次 upgrade"
}

do_uninstall() {
  need_installed
  compose down
  remove_helper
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
    ok "已停止并移除容器和升级助手，数据保留在 $DIR/data"
  fi
}

case "${1:-install}" in
  install)        do_install ;;
  upgrade)        do_upgrade ;;
  status)         do_status ;;
  auto-upgrade)   shift; do_auto "${1:-}" ;;
  uninstall)      shift; do_uninstall "${1:-}" ;;
  helper-run)     helper_run ;;
  install-helper) check_dir; need_installed; install_helper ;;
  *) die "用法：install.sh [install|upgrade|status|auto-upgrade on|off|uninstall [--purge]]" ;;
esac
