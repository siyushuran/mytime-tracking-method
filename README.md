# mytime — 个人柳比歇夫时间记录工具

本地优先的时间记录与复盘工具。数据存自己的 NAS，多端同步，断网也能记。

## 功能（V2 标准版）

- **双模式记录**：实时计时（启停/暂停）+ 事后补记（顺延承接上一条结束时间，无空间时降级到最大空白段）
- **记录编辑**：改起止时间、±5/±15 分钟微调、拆分、与下一条合并、删除
- **分类 + 配色 + 标签 + 备注**，常用活动快捷按钮（模板支持默认时长/标签/备注，可按日期范围批量排期）
- **查找与复盘**：全局搜索活动/备注/分类/标签 + 日期范围 + 仅随想视图，支持多选批量改分类/加标签/删除
- **目标进度**：分类每日 / 每周 / 每月时长目标，统计页显示完成度与超出/剩余
- **当日时间轴**：线性排列，空白段可点击直接补记
- **统计复盘**：24 小时环形图、分类占比（可下钻到活动）、标签耗时、空白时长、周/月趋势、分类排行（分类占比带名次序号，点击下钻到具体活动）
- **月报 / 年报**：周期总览（已记录/未记录/记录率/日均 + 较上期同期）、时长趋势、分类分配、Top 活动、标签耗时、目标达成、复盘摘录；支持复制摘要与打印/导出 PDF
- **每日一句复盘**：在记录页按自然日写一句话总结，随数据同步，汇总进搜索与月报/年报摘录
- **多用户**账号体系，数据按用户隔离
- **离线优先**：本地 IndexedDB 缓存 + 待同步队列 + Service Worker 应用外壳（首次联网打开后断网可启动），联网自动双向增量同步（记录级最后写入胜出）
- **数据自主**：CSV / JSON 导出，JSON 备份可「合并导入」或「替换恢复」（替换前自动快照）；删除有 5 秒撤销
- **自动备份**：启动时及每 24 小时 `VACUUM INTO` 生成一致性快照到 `data/backups/`，默认保留 30 份
- 时间藏卡：按累计时长生成可翻面的压印纪念卡（棉纸纹理 + 金属沙漏/时刻盘，鼠标光照、导出正反合图）
- 深色模式、移动端优先的类 iOS 卡片界面

## 目录结构

```
main.go                 入口
internal/store          SQLite 持久化（entities 通用实体表）+ store_test.go
internal/auth           bcrypt + HMAC JWT
internal/server         API + 前端静态资源
internal/webui          内嵌前端构建产物
web/                    Vue 3 + Vite + TS + Pinia 前端
web/tests/              领域纯函数单测（node:test + esbuild，74 用例）
docs/plans.md           三版方案设计文档
docs/backfill-requirement.md  补记领域规格与 37 条验收标准
Dockerfile / docker-compose.yml
```

## 部署（NAS，Docker）

### 方式 A：NAS 上构建（需要 NAS 能跑 docker build）

```bash
# 1. 把整个项目拷到 NAS，例如 /volume1/docker/mytime
cd /volume1/docker/mytime

# 2. 生成一个密钥（必须。compose 不再提供默认值，缺失会直接启动失败）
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
| `JWT_SECRET` | 随机 | 不固定则重启后需重新登录；compose 下**必须显式提供**，占位值（`please-change-me` 等）会被拒绝启动 |
| `DATA_DIR` | `./data` | 数据库目录 |
| `ADDR` | `:8080` | 监听地址 |
| `ALLOW_REGISTER` | `false` | 是否开放自助注册 |
| `TZ` | `Asia/Shanghai` | 影响 CSV 导出时间 |
| `BACKUP_KEEP` | `30` | 自动快照保留份数；`0` 关闭定时快照（替换恢复前快照仍会生成） |

## 忘记密码

服务端提供离线重置命令（不需要旧密码，会推进 token 版本、踢掉所有已登录设备）：

```bash
# 方式 A（容器内二进制为 /app/mytime）
docker exec mytime /app/mytime -reset-password 用户名
# 指定新密码（至少 6 位）；不指定则随机生成并打印一次
docker exec -e NEW_PASSWORD='new-password' mytime /app/mytime -reset-password 用户名

# 本地源码
DATA_DIR=./data go run . -reset-password 用户名
# 方式 B 把命令换成容器内实际二进制路径（如 /app/mytime-linux-amd64）
```

## 备份

- **自动快照**：服务启动时立即一次，之后每 24 小时 `VACUUM INTO` 到 `data/backups/mytime-YYYYMMDD-HHMMSS.mmm.db`，保留最近 `BACKUP_KEEP` 份。
- **恢复前快照**：「替换恢复」执行前自动生成 `data/backups/pre-restore-*.db`（快照失败会取消恢复），响应与提示里会带文件名。
- **推荐**：应用内「设置 → 数据备份 → 导出 JSON」，可完整还原（含分类/标签/快捷项/目标）。
- **文件级备份**：SQLite 处于 WAL 模式，运行中直接拷 `./data/` 可能拿到 `.db` 与 `-wal` 不匹配的快照。
  停服后拷贝整个目录，或用在线备份：
  ```bash
  sqlite3 data/mytime.db ".backup 'backup.db'"     # 或 VACUUM INTO 'backup.db'
  ```
- **文件级恢复**：需要回到某份自动快照时，先停服，把 `data/mytime.db` 及 `-wal` / `-shm` 移走，再复制快照为 `data/mytime.db`，启动即可。应用内导出的 JSON 备份可走「替换恢复」。
- **恢复**：「合并导入」只覆盖备份中存在的实体，备份之后新增的记录保留；
  「替换恢复」会把备份里没有的实体一并删除（写成墓碑，其他设备同步到删除），回到备份时点。
  替换恢复不可撤销，操作前会二次确认，且服务端会先自动留一份 `pre-restore-*.db` 快照。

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
3. 冲突按 `updatedAt` 记录级最后写入胜出；服务端回传 `rejected` 版本覆盖本地、`invalid` id 标记时间异常、`invalidKeys` 回执**所有**被丢弃的实体（本地保留数据，不静默丢弃）。
4. 清 dirty 只在「服务端有回执 且 本地版本仍等于推送版本」时发生：同步期间被改过的实体保留 dirty，下次继续推。
5. 本地写入用单调时间戳 `max(now, 已知版本+1)`，时钟回拨不会让删除/编辑被服务端判为旧版本而复活。
6. `serverAt` 用于时钟偏差校准：偏差 > 5 分钟时不信任服务端，改用本机时钟并提示。
7. 运行中的计时器只存本地，停止时才生成记录；暂停会保存为多段，暂停期间的空档不计入。
8. 本地缓存按账号隔离（`ownerUid`）：换账号登录会清空旧缓存，同账号重新登录保留未同步数据。

## 已知限制

- 多端同时编辑同一条记录时，后写覆盖先写（不做字段级合并）；跨端并发产生的重叠按并集统计并在时间线标记、提供修正候选，详见 `docs/backfill-requirement.md`。
- 页面级离线启动依赖 Service Worker 缓存：**首次访问需联网**，之后断网可打开并记录；清除站点数据或从未打开过的设备无法离线启动。
- 统计聚合在前端本地计算（数据量级为个人规模）。
- 自然日按**浏览器当前时区**切分：记录存的是 epoch 毫秒，跨时区旅行时历史记录的「日」归属会随之变化；跨天记录按自然日切成两段分别计入（AC-30 的既定口径）。要固定归属需改为按记录当时的时区偏移切分，属数据结构变更，未实现。
- 删除没有回收站：软删除的墓碑不会进 JSON 备份；误删可在 toast 消失前点「撤销」，过后只能靠替换恢复、自动快照或文件级备份找回。
- 无邮箱自助找回密码：忘记密码用上文的 `-reset-password` CLI 重置。
