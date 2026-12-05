# @flax/server

Flax 服务端：数据常驻服务器（`library.sqlite`、`search.sqlite`、`notes/*.md`），PDF / arXiv 网页版支持存放在**服务器本地文件系统**或**火山引擎 TOS（S3 兼容对象存储）**，配合 `apps/web` 提供开箱即用的网页端阅读与管理体验。

## 1. Linux 服务器一键安装 / 升级（systemd）

仓库自带安装脚本 [scripts/install.sh](scripts/install.sh) 与服务/反代模板（[deploy/flax-server.service](deploy/flax-server.service)、[deploy/Caddyfile](deploy/Caddyfile)、[deploy/nginx.conf](deploy/nginx.conf)），要求服务器已安装 **Node.js >= 22**：

```bash
# 本地文件存储（默认监听 127.0.0.1:3210，未指定口令时自动生成随机口令）
sudo bash apps/server/scripts/install.sh

# 指定口令并使用火山引擎 TOS 存储 PDF
sudo bash apps/server/scripts/install.sh \
  --password 'your-pass' \
  --storage tos \
  --tos-endpoint https://tos-cn-beijing.volces.com \
  --tos-bucket your-bucket \
  --tos-region cn-beijing \
  --tos-ak "$TOS_AK" \
  --tos-sk "$TOS_SK"

# 后续拉取最新代码后升级（保留 /etc/flax/server.env 与 /var/lib/flax 数据）
sudo bash apps/server/scripts/install.sh --upgrade
```

公网访问建议配合 [deploy/Caddyfile](deploy/Caddyfile) 或 [deploy/nginx.conf](deploy/nginx.conf) 配置 HTTPS 反向代理（已包含 `/api/events` SSE 禁用缓冲与 210MB PDF 上传限制）。

## 2. Docker 部署

```bash
cd apps/server
# 修改 docker-compose.yml 中的 FLAX_PASSWORD（以及可选的 FLAX_STORAGE=tos 配置）
docker compose up -d --build
```

## 3. 本地开发运行

```bash
# 1. 构建网页前端与服务端
npm run build -w @flax/web
npm run build -w @flax/server

# 2. 启动服务端（默认监听 http://127.0.0.1:3210，数据放在 ~/.flax-server）
FLAX_PASSWORD=your-pass npm run start -w @flax/server
```

开发时也可以配合 Vite 热更新前端：
- 终端 1：`FLAX_PASSWORD=your-pass npm run dev -w @flax/server`
- 终端 2：`npm run dev -w @flax/web`（访问 `http://localhost:5180`，`/api` 与 `/files` 自动代理到 `127.0.0.1:3210`）

## 4. 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `FLAX_DATA_DIR` | `~/.flax-server` | SQLite、笔记与本地文件存储目录 |
| `FLAX_HOST` | `127.0.0.1` | 监听地址；非回环地址必须设置 `FLAX_PASSWORD`（除非 `FLAX_ALLOW_NO_AUTH=1`） |
| `FLAX_PORT` | `3210` | 监听端口 |
| `FLAX_PASSWORD` | 空 | 网页端访问口令（签发 `HttpOnly` Cookie） |
| `FLAX_ALLOW_NO_AUTH` | `false` | 前置 Caddy / Tailscale 等反代已做鉴权时设为 `1` |
| `FLAX_COOKIE_SECURE` | `auto` | `auto` / `always` / `never` |
| `FLAX_STORAGE` | `local` | `local`（服务器磁盘）或 `tos`（火山引擎 TOS / S3 兼容） |
| `FLAX_TOS_ENDPOINT` | — | 如 `https://tos-cn-beijing.volces.com` |
| `FLAX_TOS_BUCKET` | — | 桶名称 |
| `FLAX_TOS_REGION` | `cn-beijing` | 区域 |
| `FLAX_TOS_ACCESS_KEY` | — | Access Key |
| `FLAX_TOS_SECRET_KEY` | — | Secret Key |
| `FLAX_TOS_PREFIX` | `blobs` | 对象键前缀 |
| `FLAX_TOS_PATH_STYLE` | `false` | MinIO 等路径风格服务设为 `true` |
| `FLAX_TOS_PRESIGN` | `false` | `true` 时 `/files/:hash` 返回 302 预签名直链（需在桶配好 CORS） |
