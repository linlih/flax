#!/usr/bin/env bash
# Flax 服务端安装 / 升级 / 卸载脚本（面向 Linux systemd 服务器）。
# 用法示例：
#   sudo bash apps/server/scripts/install.sh
#   sudo bash apps/server/scripts/install.sh --host 0.0.0.0 --port 3210 --password 'your-pass'
#   sudo bash apps/server/scripts/install.sh --storage tos --tos-endpoint https://tos-cn-beijing.volces.com --tos-bucket my-papers --tos-region cn-beijing --tos-ak ... --tos-sk ...
#   sudo bash apps/server/scripts/install.sh --upgrade
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$SERVER_DIR/../.." && pwd)"

INSTALL_DIR="/opt/flax"
DATA_DIR="/var/lib/flax"
ENV_FILE="/etc/flax/server.env"
SERVICE_NAME="flax-server"
SERVICE_USER="flax"
HOST="127.0.0.1"
PORT="3210"
PASSWORD=""
STORAGE="local"
TOS_ENDPOINT=""
TOS_BUCKET=""
TOS_REGION="cn-beijing"
TOS_AK=""
TOS_SK=""
TOS_PREFIX="blobs"
TOS_PATH_STYLE="false"
TOS_PRESIGN="false"
MODE="install"
NON_INTERACTIVE=0
FORCE_ENV=0

usage() {
  cat <<'EOF'
Flax 服务端安装脚本（Linux / systemd）

用法：
  install.sh [选项]

选项：
  --install-dir DIR     安装目录（默认：/opt/flax）
  --data-dir DIR        数据目录，存放 SQLite、笔记与本地文件（默认：/var/lib/flax）
  --env-file FILE       环境变量配置路径（默认：/etc/flax/server.env）
  --service-name NAME   systemd 服务名（默认：flax-server）
  --user USER           运行服务的系统用户（默认：flax）
  --host HOST           监听地址（默认：127.0.0.1；前有 Caddy/Nginx 反代建议保持 127.0.0.1）
  --port PORT           监听端口（默认：3210）
  --password PASS       访问口令（留空则自动生成随机口令）
  --storage TYPE        文件存储方式：local 或 tos（默认：local）
  --tos-endpoint URL    TOS/S3 Endpoint（如 https://tos-cn-beijing.volces.com）
  --tos-bucket NAME     TOS/S3 桶名
  --tos-region REGION   TOS/S3 区域（默认：cn-beijing）
  --tos-ak KEY          Access Key
  --tos-sk SECRET       Secret Key
  --tos-prefix PREFIX   对象前缀（默认：blobs）
  --tos-path-style      使用路径风格访问（MinIO 等设为开启）
  --tos-presign         启用 302 预签名直链（需在桶配置 CORS）
  --force-env           覆盖已存在的环境变量文件
  --non-interactive     非交互模式，不提问直接用默认值或传入参数
  --upgrade             升级已有安装（重新构建并更新程序，保留数据与配置）
  --uninstall           停止服务并移除程序目录（保留数据目录与配置）
  -h, --help            显示帮助
EOF
}

log() {
  printf '[flax-install] %s\n' "$*"
}

die() {
  printf '[flax-install] 错误：%s\n' "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-dir) INSTALL_DIR="${2:?缺少参数}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?缺少参数}"; shift 2 ;;
    --env-file) ENV_FILE="${2:?缺少参数}"; shift 2 ;;
    --service-name) SERVICE_NAME="${2:?缺少参数}"; shift 2 ;;
    --user) SERVICE_USER="${2:?缺少参数}"; shift 2 ;;
    --host) HOST="${2:?缺少参数}"; shift 2 ;;
    --port) PORT="${2:?缺少参数}"; shift 2 ;;
    --password) PASSWORD="${2:?缺少参数}"; shift 2 ;;
    --storage) STORAGE="${2:?缺少参数}"; shift 2 ;;
    --tos-endpoint) TOS_ENDPOINT="${2:?缺少参数}"; shift 2 ;;
    --tos-bucket) TOS_BUCKET="${2:?缺少参数}"; shift 2 ;;
    --tos-region) TOS_REGION="${2:?缺少参数}"; shift 2 ;;
    --tos-ak) TOS_AK="${2:?缺少参数}"; shift 2 ;;
    --tos-sk) TOS_SK="${2:?缺少参数}"; shift 2 ;;
    --tos-prefix) TOS_PREFIX="${2:?缺少参数}"; shift 2 ;;
    --tos-path-style) TOS_PATH_STYLE="true"; shift ;;
    --tos-presign) TOS_PRESIGN="true"; shift ;;
    --force-env) FORCE_ENV=1; shift ;;
    --non-interactive) NON_INTERACTIVE=1; shift ;;
    --upgrade) MODE="upgrade"; shift ;;
    --uninstall) MODE="uninstall"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（运行 --help 查看说明）" ;;
  esac
done

require_root_if_system() {
  if [[ "$EUID" -ne 0 ]] && [[ "$INSTALL_DIR" == /opt/* || "$ENV_FILE" == /etc/* ]]; then
    die "写入 $INSTALL_DIR / $ENV_FILE 需要 root 权限，请使用 sudo 运行。"
  fi
}

check_node() {
  command -v node >/dev/null 2>&1 || die "未检测到 Node.js，请先安装 Node.js >= 22（推荐 22 LTS）。"
  local ver major
  ver="$(node -v)"
  major="${ver#v}"
  major="${major%%.*}"
  if [[ "$major" -lt 22 ]]; then
    die "当前 Node.js 版本为 $ver，要求 >= v22.0.0（需要内置 node:sqlite）。"
  fi
  command -v npm >/dev/null 2>&1 || die "未检测到 npm。"
  log "检测到 Node.js $ver"
}

if [[ "$MODE" == "uninstall" ]]; then
  require_root_if_system
  UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl stop "$SERVICE_NAME" 2>/dev/null || true
    systemctl disable "$SERVICE_NAME" 2>/dev/null || true
    rm -f "$UNIT_PATH"
    systemctl daemon-reload || true
  fi
  rm -rf "$INSTALL_DIR"
  log "已卸载服务与程序目录：$INSTALL_DIR"
  log "已保留数据目录与配置文件：$DATA_DIR / $ENV_FILE（如需彻底删除请手动清理）"
  exit 0
fi

OS_NAME="$(uname -s)"
if [[ "$OS_NAME" != "Linux" ]]; then
  die "当前系统为 $OS_NAME；install.sh 用于 Linux systemd 服务器部署。本机开发或测试请用：\n  npm run build -w @flax/web && npm run build -w @flax/server && FLAX_PASSWORD=your-pass npm run start -w @flax/server"
fi

require_root_if_system
check_node
NODE_BIN="$(command -v node)"

if [[ "$MODE" == "install" && "$NON_INTERACTIVE" -eq 0 && -t 0 ]]; then
  if [[ -z "$PASSWORD" && ! -f "$ENV_FILE" ]]; then
    read -r -s -p "设置网页访问口令（直接回车将自动生成随机口令）：" input_pw || true
    printf '\n'
    PASSWORD="$input_pw"
  fi
  if [[ "$STORAGE" == "tos" ]]; then
    [[ -n "$TOS_ENDPOINT" ]] || read -r -p "TOS Endpoint（如 https://tos-cn-beijing.volces.com）：" TOS_ENDPOINT
    [[ -n "$TOS_BUCKET" ]] || read -r -p "TOS Bucket：" TOS_BUCKET
    [[ -n "$TOS_AK" ]] || read -r -p "TOS Access Key：" TOS_AK
    [[ -n "$TOS_SK" ]] || { read -r -s -p "TOS Secret Key：" TOS_SK; printf '\n'; }
  fi
fi

if [[ "$STORAGE" == "tos" ]]; then
  [[ -n "$TOS_ENDPOINT" && -n "$TOS_BUCKET" && -n "$TOS_AK" && -n "$TOS_SK" ]] || die "使用 tos 存储时必须提供 --tos-endpoint、--tos-bucket、--tos-ak 和 --tos-sk。"
elif [[ "$STORAGE" != "local" ]]; then
  die "--storage 只支持 local 或 tos（收到：$STORAGE）"
fi

log "在仓库构建前端与服务端产物..."
cd "$REPO_ROOT"
if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
  npm ci --ignore-scripts
fi
npm run build -w @flax/web
npm run build -w @flax/server

log "准备运行用户与目录..."
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi
SERVICE_GROUP="$(id -gn "$SERVICE_USER")"

mkdir -p "$INSTALL_DIR/apps/server" "$INSTALL_DIR/apps/web" "$DATA_DIR" "$(dirname "$ENV_FILE")"
cp "$REPO_ROOT/package.json" "$REPO_ROOT/package-lock.json" "$INSTALL_DIR/"
mkdir -p "$INSTALL_DIR/packages/core" "$INSTALL_DIR/packages/ui" \
  "$INSTALL_DIR/apps/desktop" "$INSTALL_DIR/apps/mobile" "$INSTALL_DIR/apps/extension"
cp "$REPO_ROOT/packages/core/package.json" "$INSTALL_DIR/packages/core/"
cp "$REPO_ROOT/packages/ui/package.json" "$INSTALL_DIR/packages/ui/"
cp "$REPO_ROOT/apps/desktop/package.json" "$INSTALL_DIR/apps/desktop/"
cp "$REPO_ROOT/apps/mobile/package.json" "$INSTALL_DIR/apps/mobile/"
cp "$REPO_ROOT/apps/extension/package.json" "$INSTALL_DIR/apps/extension/"
cp "$REPO_ROOT/apps/web/package.json" "$INSTALL_DIR/apps/web/"
cp "$REPO_ROOT/apps/server/package.json" "$INSTALL_DIR/apps/server/"

rm -rf "$INSTALL_DIR/apps/server/dist" "$INSTALL_DIR/apps/web/dist"
cp -R "$REPO_ROOT/apps/server/dist" "$INSTALL_DIR/apps/server/dist"
cp -R "$REPO_ROOT/apps/web/dist" "$INSTALL_DIR/apps/web/dist"

log "在 $INSTALL_DIR 安装生产依赖..."
(cd "$INSTALL_DIR" && npm ci --omit=dev --ignore-scripts)

GENERATED_PW=""
if [[ ! -f "$ENV_FILE" || "$FORCE_ENV" -eq 1 ]]; then
  if [[ -z "$PASSWORD" ]]; then
    PASSWORD="$("$NODE_BIN" -e "console.log(require('node:crypto').randomBytes(18).toString('base64url'))")"
    GENERATED_PW="$PASSWORD"
  fi
  umask 077
  cat >"$ENV_FILE" <<EOF
FLAX_HOST=$HOST
FLAX_PORT=$PORT
FLAX_DATA_DIR=$DATA_DIR
FLAX_WEB_DIST=$INSTALL_DIR/apps/web/dist
FLAX_PASSWORD=$PASSWORD
FLAX_STORAGE=$STORAGE
EOF
  if [[ "$STORAGE" == "tos" ]]; then
    cat >>"$ENV_FILE" <<EOF
FLAX_TOS_ENDPOINT=$TOS_ENDPOINT
FLAX_TOS_BUCKET=$TOS_BUCKET
FLAX_TOS_REGION=$TOS_REGION
FLAX_TOS_ACCESS_KEY=$TOS_AK
FLAX_TOS_SECRET_KEY=$TOS_SK
FLAX_TOS_PREFIX=$TOS_PREFIX
FLAX_TOS_PATH_STYLE=$TOS_PATH_STYLE
FLAX_TOS_PRESIGN=$TOS_PRESIGN
EOF
  fi
  chown root:"$SERVICE_GROUP" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
  log "已写入配置：$ENV_FILE"
else
  log "保留已有配置：$ENV_FILE"
fi

chown -R "$SERVICE_USER:$SERVICE_GROUP" "$INSTALL_DIR" "$DATA_DIR"

if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
  UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"
  sed \
    -e "s|__FLAX_USER__|$SERVICE_USER|g" \
    -e "s|__FLAX_GROUP__|$SERVICE_GROUP|g" \
    -e "s|__INSTALL_DIR__|$INSTALL_DIR|g" \
    -e "s|__DATA_DIR__|$DATA_DIR|g" \
    -e "s|__ENV_FILE__|$ENV_FILE|g" \
    -e "s|__NODE_BIN__|$NODE_BIN|g" \
    "$SERVER_DIR/deploy/flax-server.service" >"$UNIT_PATH"
  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME"
  systemctl restart "$SERVICE_NAME"

  # 从 env 文件读取实际端口做健康检查
  CHECK_PORT="$("$NODE_BIN" -e "const fs=require('node:fs');const m=/^FLAX_PORT=(\d+)/m.exec(fs.readFileSync(process.argv[1],'utf8'));console.log(m?m[1]:'3210')" "$ENV_FILE")"
  for _ in $(seq 1 30); do
    if "$NODE_BIN" -e "fetch('http://127.0.0.1:' + process.argv[1] + '/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" "$CHECK_PORT"; then
      log "服务启动成功，健康检查通过：http://127.0.0.1:${CHECK_PORT}/healthz"
      break
    fi
    sleep 0.5
  done
  log "查看运行状态：systemctl status $SERVICE_NAME"
  log "查看实时日志：journalctl -u $SERVICE_NAME -f"
else
  log "未检测到运行中的 systemd，跳过服务注册。可手动启动："
  log "  set -a && source $ENV_FILE && set +a && $NODE_BIN $INSTALL_DIR/apps/server/dist/index.js"
fi

if [[ -n "$GENERATED_PW" ]]; then
  printf '\n========================================\n'
  printf '首次安装已为你生成访问口令：\n  %s\n' "$GENERATED_PW"
  printf '（保存在 %s，可随时修改后重启服务）\n' "$ENV_FILE"
  printf '========================================\n'
fi

log "反向代理模板见：$SERVER_DIR/deploy/Caddyfile 与 $SERVER_DIR/deploy/nginx.conf"
