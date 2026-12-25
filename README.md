# mytime — 个人柳比歇夫时间记录工具

本地优先的时间记录与复盘工具。数据存自己的 NAS，多端同步，断网也能记。

## 功能（V2 标准版）

- **双模式记录**：实时计时（启停/暂停）+ 事后补记（顺延承接上一条结束时间，无空间时降级到最大空白段）
- **记录编辑**：改起止时间、±5/±15 分钟微调、拆分、与下一条合并、删除
- **分类 + 配色 + 标签 + 备注**，常用活动快捷按钮
- **当日时间轴**：线性排列，空白段可点击直接补记
- **统计复盘**：24 小时环形图、分类占比（可下钻到活动）、空白时长、周/月趋势、活动排行 Top10
- **多用户**账号体系，数据按用户隔离
- **离线优先**：本地 IndexedDB 缓存 + 待同步队列，联网自动双向增量同步（记录级最后写入胜出）
- **数据自主**：CSV / JSON 导出，JSON 备份导入恢复
- 深色模式、移动端优先的类 iOS 卡片界面

## 目录结构

```
main.go                 入口
internal/store          SQLite 持久化（entities 通用实体表）+ store_test.go
internal/auth           bcrypt + HMAC JWT
internal/server         API + 前端静态资源
internal/webui          内嵌前端构建产物
web/                    Vue 3 + Vite + TS + Pinia 前端
web/tests/              领域纯函数单测（node:test + esbuild，46 用例）
docs/plans.md           三版方案设计文档
docs/backfill-requirement.md  补记领域规格与 37 条验收标准
Dockerfile / docker-compose.yml
```

## 部署（NAS，Docker）

### 方式 A：NAS 上构建（需要 NAS 能跑 docker build）

```bash
# 1. 把整个项目拷到 NAS，例如 /volume1/docker/mytime
cd /volume1/docker/mytime

# 2. 生成一个密钥（重启后登录态不失效，必须固定）
echo "JWT_SECRET=$(openssl rand -hex 32)" > .env

# 3. 启动
docker compose up -d --build
```

### 方式 B：本地交叉编译二进制 + 通用容器（NAS 无构建能力时用，已在飞牛 NAS 验证）

```bash
# 本地：交叉编译静态二进制（前端已内嵌）
cd web && npm run build && cd ..
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/mytime-linux-amd64 .

# 上传二进制与启动脚本到 NAS 目录，例如 /vol2/1000/DOCKER/mytime/
#   dist/mytime-linux-amd64
#   dist/run.sh        （内容：chmod +x 二进制; exec 二进制）
# 然后在 NAS 上创建容器（飞牛可用 fnos-cli docker container create）：
#   镜像 alpine:3.20，端口 18080:8080，挂载 /vol2/1000/DOCKER/mytime:/app
#   环境变量 TZ=Asia/Shanghai ADDR=:8080 DATA_DIR=/app/data JWT_SECRET=<固定密钥>
#   启动命令 sh /app/run.sh，重启策略 always
```

升级时只需覆盖上传新二进制并重启容器。

- 容器监听 `8080`；方式 A 数据在 `./data/mytime.db`，方式 B 数据在 `<挂载目录>/data/mytime.db`（SQLite，WAL 模式）。
- 反代：把域名 HTTPS 转发到 `NAS内网IP:8080`，并带上 `X-Forwarded-Proto: https`
  （Cookie 的 Secure 标记依赖它，否则 HTTPS 下会反复掉登录）。
- 首次访问注册第一个账号，之后自助注册自动关闭（`ALLOW_REGISTER=true` 可放开）。

### 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `JWT_SECRET` | 随机 | 不固定则重启后需重新登录 |
| `DATA_DIR` | `./data` | 数据库目录 |
| `ADDR` | `:8080` | 监听地址 |
| `ALLOW_REGISTER` | `false` | 是否开放自助注册 |
| `TZ` | `Asia/Shanghai` | 影响 CSV 导出时间 |

## 备份

- 直接拷 `./data/` 目录即可（SQLite 单文件 + WAL）。
- 应用内「设置 → 数据备份」可导出 JSON 全量备份 / CSV 明细，JSON 可原样导入恢复。

## 本地开发

```bash
# 后端
go run .

# 前端（另开终端，自动代理 /api 到 127.0.0.1:8080）
cd web && npm install && npm run dev

# 类型检查 / 单测 / 构建（构建产物写入 internal/webui/dist）
cd web && npm run typecheck && npm run test && npm run build

# Go 单测
go test ./...
```

> Windows 上若 `vite build` 报 esbuild `Access is denied`，用项目内临时目录重试：
> `TMPDIR="$PWD/.tmp" TEMP="$PWD/.tmp" TMP="$PWD/.tmp" npm run build`

## 同步机制

1. 所有写操作先落本地 IndexedDB 并标记 dirty；记录写入前统一过分钟精度规范型闸门（`web/src/utils/record.ts`）。
2. 联网后 `POST /api/sync` 批量推送 dirty 实体，同时按 `since=rev` 拉回增量与 `serverAt`。
3. 冲突按 `updatedAt` 记录级最后写入胜出；服务端回传 `rejected` 版本覆盖本地、`invalid` id 标记时间异常（本地保留数据，不静默丢弃）。
4. `serverAt` 用于时钟偏差校准：偏差 > 5 分钟时不信任服务端，改用本机时钟并提示。
5. 运行中的计时器只存本地，停止时才生成记录，避免半成品在多端流转。

## 已知限制

- 多端同时编辑同一条记录时，后写覆盖先写（不做字段级合并）；跨端并发产生的重叠按并集统计并在时间线标记、提供修正候选，详见 `docs/backfill-requirement.md`。
- 页面级离线打开依赖浏览器缓存；完整 PWA 离线启动属于 V3 范围。
- 统计聚合在前端本地计算（数据量级为个人规模）。
