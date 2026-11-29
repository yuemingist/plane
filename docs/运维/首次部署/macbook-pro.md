# Plane 开发环境（MacBook Pro）运维文档

> 主机：明哥的 MacBook Pro（macOS，Apple Silicon，用户 yueming）——**当前主力开发机**（2026-11-29 由旧 Mac mini 迁移而来，mini 文档见 [README.md](./README.md)）
> 首次部署日期：2026-11-29（子项目经理 zcode 会话执行，方案A 数据迁移，明哥拍板 OrbStack）
> 部署方式：官方本地开发流程（`docker-compose-local.yml` + tmux dev server），非 deployments/ 生产镜像方式

## 环境信息

| 项          | 值                                                                      |
| ----------- | ----------------------------------------------------------------------- |
| 仓库        | `~/Develop/plane`（origin=yuemingist/plane，upstream=makeplane/plane）  |
| Docker      | **OrbStack 2.2.5**（Engine 29.8.2；明哥指定，Docker Desktop 已弃用）    |
| Node / pnpm | v26.10.0 / 11.10.0（仓库内按 packageManager 自动切换）                  |
| uv          | **0.12.21**（必须严格等于 apps/api/pyproject.toml 的 required-version） |
| tmux / git  | 3.8（Homebrew）/ 2.54                                                   |
| Tailscale   | 已入网，本机名 `yuemingmacbook-pro.tail43aa97.ts.net`（100.93.3.52）    |
| 代理        | FlClash for oixCloud，127.0.0.1:7890（系统代理 + launchctl 注入 Orca）  |
| AI 工具     | Orca 1.4.281 / pi 1.7.0（openai-codex 已登录）/ agy（Antigravity）      |

## 访问地址

| 服务        | 本机（主用）                      | Tailscale（远程备路）                                               |
| ----------- | --------------------------------- | ------------------------------------------------------------------- |
| Web         | http://localhost:3000             | http://yuemingmacbook-pro.tail43aa97.ts.net:3000                    |
| Admin       | http://localhost:3001/god-mode/   | …:3001/god-mode/                                                    |
| Space       | http://localhost:3002/spaces/     | …:3002/spaces/                                                      |
| Live 健康检 | http://localhost:3100/live/health | …:3100/live/health                                                  |
| API         | http://localhost:8000             | …:8000                                                              |
| MinIO       | （不直访，走预签名）              | http://yuemingmacbook-pro.tail43aa97.ts.net:9000（容器/浏览器双端） |

- v1.5.0 起有严格跨域 Origin 校验：CORS_ALLOWED_ORIGINS 已含 localhost×4 + Tailscale×4（apps/api/.env）。
- 账号见 [../测试账号.md](../测试账号.md)。

## 网络要点（新机与 mini 的最大差异）

1. **docker.io 被墙**：直连 auth.docker.io/registry-1.docker.io 均 EOF/超时。
   已在 `~/.orbstack/config/docker.json` 配 `registry-mirrors`（docker.m.daocloud.io、docker.1ms.run）+ daemon proxies（host.docker.internal:7890）。
   拉镜像前确保 **FlClash 在运行**（系统代理 127.0.0.1:7890）。
2. **gpt/gemini 出网必须代理**：pi（openai-codex）与 agy（Gemini）调用前需 `export http_proxy/https_proxy/all_proxy=http://127.0.0.1:7890`。
   已通过 `launchctl setenv` 注入用户域并重启 Orca——**Orca 启动的所有对话默认带代理**（含 no_proxy 排除 localhost/内网/Tailscale）。重置方法：重跑 launchctl setenv 后重启 Orca。
3. pnpm install / PyPI / alpine CDN 本机直连可用，无需代理。

## 日常启停

```bash
# ---- 后端（Docker/OrbStack）----
cd ~/Develop/plane
docker compose -f docker-compose-local.yml up -d      # 启动（数据卷保留）
docker compose -f docker-compose-local.yml down       # 停止（切勿加 -v，会删库）
# 首次或迁移后 migrator 若因 DB 初始化竞争 Exited(1)：docker compose -f docker-compose-local.yml run --rm migrator

# ---- 前端（tmux 会话 plane，5 窗口）----
tmux kill-session -t plane
cd ~/Develop/plane && mkdir -p .logs
tmux new-session -d -s plane -n pkg  'pnpm turbo run dev --concurrency=18 --filter="@plane/*" 2>&1 | tee .logs/packages.log'
tmux new-window -d -t plane -n web   -c ~/Develop/plane/apps/web   'pnpm exec react-router dev -c vite.config.local.ts --port 3000 2>&1 | tee ~/Develop/plane/.logs/web.log'
tmux new-window -d -t plane -n admin -c ~/Develop/plane/apps/admin 'pnpm exec react-router dev -c vite.config.local.ts --port 3001 2>&1 | tee ~/Develop/plane/.logs/admin.log'
tmux new-window -d -t plane -n space -c ~/Develop/plane/apps/space 'pnpm exec react-router dev -c vite.config.local.ts --port 3002 2>&1 | tee ~/Develop/plane/.logs/space.log'
tmux new-window -d -t plane -n live  -c ~/Develop/plane/apps/live  'pnpm dev 2>&1 | tee ~/Develop/plane/.logs/live.log'
# 先等 pkg 窗口构建完（约 1 分钟）再开其余窗口更稳

# ---- 健康检查（H3-H7 一屏）----
for u in "http://localhost:3000" "http://localhost:3001/god-mode/" "http://localhost:3002/spaces/" "http://localhost:3100/live/health" "http://localhost:8000"; do
  printf "%-45s → HTTP %s\n" "$u" "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$u")"
done
```

- 本机特有：`vite.config.local.ts` 三件套（web/admin/space）监听 0.0.0.0 + Tailscale allowedHosts，已在 `.git/info/exclude`（mini 同款做法）。
- docker CLI 在 `~/.orbstack/bin`（已写入 ~/.zshrc PATH）。

## 数据迁移记录（2026-11-29，方案A）

- `pg_dump -U plane --clean --if-exists plane`（mini 容器实名 **plane-plane-db-1**）1.0M 流式恢复；恢复前停 api/worker/beat，恢复后重启。
- MinIO 数据：silo 镜像无 tar，借 mini 本地 `plane-api` 镜像 `docker run --rm -v plane_uploads:/export --entrypoint tar plane-api czf - -C /export .` 打包（126K/39 条），本机停 minio → 清空 `plane_uploads` 卷 → 解包 → 起回。
- 核对口径：2 workspaces / 5 projects / 49 issues / 迁移 129，与 mini 逐项一致；UI 工作项计数 16 = DB 26 减归档/删除态。

## 已知限制与排查

| 症状                                                       | 原因                                | 处置                                                                                      |
| ---------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `docker pull` TLS/EOF                                      | FlClash 未运行                      | 启动 FlClash（7890）再拉                                                                  |
| Orca 对话报 `FAILED_PRECONDITION / location not supported` | 代理环境丢失                        | launchctl setenv ×6 + 重启 Orca（见上）                                                   |
| pi 报 Sign in / 401                                        | pi 登录态失效                       | 终端跑 `pi auth login openai-codex`（浏览器授权）                                         |
| 远程 403 Blocked host                                      | 未用 `-c vite.config.local.ts` 启动 | 用上方 tmux 命令                                                                          |
| turbo 报 Invalid task configuration                        | 未带 `--concurrency=18`             | 补参数                                                                                    |
| API 500/上传失败                                           | MinIO endpoint/凭据                 | 核对 apps/api/.env 与根 .env 的 AWS 三件套一致                                            |
| 迁移号疑问                                                 | 官方止 0125，自有 0126-0129         | `SELECT max(split_part(name,'_',1)::int) FROM django_migrations WHERE app='db';` 应为 129 |

## 与 mini 环境的差异清单（同步上游文档时注意）

- Docker：OrbStack（mini 同为 OrbStack；Docker Desktop 曾评估后弃用）
- S3 endpoint：本机 Tailscale 名（mini 为 mini 名）——**换机需同步改 apps/api/.env 的 AWS_S3_ENDPOINT_URL 与 CORS**
- mini 保留作历史参考环境（tests 栈容器仍在跑，互不影响）
