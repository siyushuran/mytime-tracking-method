# 个人柳比歇夫时间记录工具 — 三版方案

> 需求来源：《个人柳比歇夫时间记录工具 需求清单》
> 对齐结论：Go 后端 + Docker 部署在 NAS，数据全存 NAS，多用户，多端同步，支持离线记录，域名 + 反代 + HTTPS，前端由我推荐，视觉走类 iOS 拟物卡片风，三版按功能范围递增。
> 状态：V2 标准版已实现并上线飞牛 NAS（2026-12-25）；2026-12-31 完成 V3 全量：保底措施（PWA 离线外壳、自动快照、删除撤销、密码重置 CLI）、可找可复盘（搜索/随想、目标、标签统计、周/月记录率、月报/年报、每日一句复盘）与效率迭代（计时冲突修正、模板排期、批量编辑）。实际部署步骤见 `README.md`，补记领域规格与验收标准见 `docs/backfill-requirement.md`。

---

## 0. 已对齐的决策

| 维度 | 结论 |
| --- | --- |
| 后端 | Go，单二进制，Docker 容器 |
| 数据库 | SQLite 单文件，挂 NAS 卷（纯 Go 驱动 `modernc.org/sqlite`，无 cgo，镜像小） |
| 前端 | Vue 3 + Vite + TypeScript + Pinia + Vue Router，Tailwind 定制 iOS 卡片风主题；构建产物由 Go `embed` 打进同一二进制 |
| 图表 | ECharts（环形 24h 图、饼图、趋势折线、条形图） |
| 部署 | docker-compose 单容器 + 数据卷 `/data`；NAS 已有反代（域名 + HTTPS）转发到容器端口 |
| 鉴权 | 多用户账号体系：用户名 + 密码（bcrypt），JWT 存 httpOnly Cookie；所有业务表带 `user_id` 隔离 |
| 同步 | 前端 IndexedDB 本地库 + dirty 队列，联网自动增量双向同步；冲突按 `updatedAt` 记录级最后写入胜出，`rev` 仅作增量拉取水位线 |
| 视觉 | 类 iOS 拟物卡片：大圆角、柔和阴影、分组卡片、底部 Tab 栏（移动端），桌面端左导航 |

### 为什么前端选 Vue 3 + Vite（而不是单文件 HTML / React）

- 单文件 HTML 在「离线同步 + 多页统计 + 环形图 + 响应式」叠加后会迅速失控，后期加 P2（目标、报告）几乎必然重写。
- Vue 3 模板直观、状态管理（Pinia）轻、组合式 API 适合写「记录表单 + 计时器」这类交互；React 也可行，但对你这种「自己维护、偶尔改」的场景，Vue 的心智负担更低。
- 关键点：产物是**静态文件**，被 Go `embed` 打包，运行时仍是**一个容器**，不引入 Node 服务，Docker 部署和纯静态方案一样简单。

---

## 1. 数据模型（SQLite，三版共用；已按通用实体表落地）

```
users(id, username, pw_hash, created_at, rev)
entities(user_id, kind, id, data JSON, updated_at, deleted, rev)
  PRIMARY KEY(user_id, kind, id)
  INDEX idx_entities_rev(user_id, rev)
```

- `kind` ∈ `category | tag | record | shortcut | goal | note`；`goal` / `note` 为 V3 预留，当前仅同步层放行，无 UI。
- 所有可同步对象共用一张表与同一条同步代码路径，新增实体类型不改表结构；记录字段（`activity` / `categoryId` / `tagIds` / `start` / `end` / `note`）存 `data` JSON。
- `start` / `end` 存 UTC 毫秒时间戳（前端归一化为分钟精度），前端按本地时区渲染；跨时区不乱。
- `deleted` 软删除 + `updated_at`：同步与冲突判定需要；`rev` 是用户级单调递增版本号，仅作增量拉取水位线。
- 服务端唯一入库过滤点 `store.acceptable()`：校验 kind/id/载荷大小/JSON 对象结构，record 额外要求 `end > start`；非法 record 的 id 通过 `invalid` 回传。

## 2. 同步机制（三版共用骨架，V2 做完整）

- **写路径**：所有写操作先落本地 IndexedDB → 标记 dirty → 联网后 `POST /api/sync` 提交 `{since, changes}`。
- **读路径**：同一次请求按 `since=rev` 拉回增量 `changes` 与新 `rev`，合并进本地；返回 `serverAt` 供前端做时钟校准（偏差 > 5 分钟改用本机时钟）。
- **冲突**：同一条记录两端都改 → 按 `updatedAt` 记录级**最后写入胜出**，被服务端拒绝的条目随 `rejected` 回传服务端版本覆盖本地。
- **计时器**：运行中的计时器只存本地（`localStorage`），停止时才生成 record 入库，避免半成品在多端流转。

## 3. 三版范围对比

| 模块 | V1 最小可用（P0） | V2 标准版（P0+P1） | V3 全量（P0+P1+P2） |
| --- | :-: | :-: | :-: |
| 补记模式（承接上条结束时间） | ✅ | ✅ | ✅ |
| 实时计时器（启停/暂停） | ✅ | ✅ | ✅ |
| 记录编辑 / 拆分 / 合并 | ✅ | ✅ | ✅ |
| 分类（自定义 + 配色） | ✅ | ✅ | ✅ |
| 标签 | ✅ | ✅ | ✅ |
| 备注 / 随想 | ✅ | ✅ | ✅ |
| 常用活动快捷按钮 | ✅ | ✅ | ✅ |
| 当日线性时间轴 | ✅ | ✅ | ✅ |
| 分类时长汇总（占比 + 饼图/条形） | ✅ | ✅ | ✅ |
| 日 / 周 / 月切换 | ✅ | ✅ | ✅ |
| CSV / JSON 导出 + 导入恢复 | ✅ | ✅ | ✅ |
| 多用户登录 + NAS 存储 | ✅ | ✅ | ✅ |
| 环形 24 小时图 | — | ✅ | ✅ |
| 趋势分析（分类时长变化） | — | ✅ | ✅ |
| 空白时长提示（未记录） | — | ✅ | ✅ |
| 分类排行 Top N（并入分类占比） | — | ✅ | ✅ |
| 分类下钻 | — | ✅ | ✅ |
| 时长快捷调整（±5 / ±15） | — | ✅ | ✅ |
| 完整离线同步（IndexedDB + 冲突处理） | 基础（断网只读/简单重试） | ✅ | ✅ |
| 响应式打磨（移动端优先） | 基础可用 | ✅ | ✅ |
| 深色模式 | — | ✅ | ✅ |
| 分类时长目标 + 完成度 | — | — | ✅（2026-12-31） |
| 月度 / 年度时间报告 | — | — | ✅（2026-12-31，打印/PDF + 摘要复制） |
| PWA（加桌面、离线可用） | — | — | ✅（离线外壳，首次访问需联网） |
| 每日一句复盘 | — | — | ✅（2026-12-31） |
| SQLite 定时快照备份到 NAS | — | — | ✅（启动 + 每 24h，保留 30 份，替换恢复前另留快照） |

---

## 4. 各版细节

### V1 — 最小可用（先跑通闭环）

**目标**：一周内能在手机和电脑上真正开始记，把「记录 + 看当日 + 导出」闭环跑通。

- **后端**：Go + SQLite；`users` 登录注册（首次访问引导建号）、`categories` / `tags` / `records` / `shortcuts` CRUD；`/api/sync` 简化版（整包上传下载，不做增量）；静态资源 `embed`。
- **前端**：3 个页面 —— 记录（今日时间轴 + 顶部「补记一条」+ 计时器 + 快捷按钮）、统计（分类汇总 + 日/周/月）、设置（分类管理、标签、导入导出、账号）。
- **同步**：在线为主。断网时写入本地队列，联网后整包重放；不做增量拉取（数据量小，够用）。
- **不做**：环形图、趋势、排行、深色、PWA。
- **交付**：`docker-compose.yml` + 镜像 + 使用说明。

### V2 — 标准版（推荐作为正式版）

**目标**：补齐复盘能力和体验细节，成为每天愿意打开的工具。

- V1 全部 +
- **环形 24 小时图**：当日时间块按分类着色，空白段显示为灰色缺口，一眼看出时间去向。
- **趋势分析**：周/月维度下，选定分类看每日时长折线/柱状。
- **空白时长提示**：当日「未记录」总时长 + 时间轴上的虚线空隙，支持点击空隙直接补记。
- **分类排行**：并入「分类占比」卡片，按时长降序带名次序号，点分类下钻看具体活动构成（不再单列重复卡片）。
- **分类下钻**：点分类 → 该分类下各活动占比。
- **完整离线同步**：增量 `since=rev` 拉取 + `updatedAt` LWW 冲突判定 + 冲突提示。
- **深色模式** + 响应式打磨（移动端底部 Tab、桌面端侧栏，触控热区 ≥ 44px）。
- **±5 / ±15 分钟** 快捷调整。

### V3 — 全量（含远期扩展）

- V2 全部 +
- **分类时长目标**：每日/每周目标分钟数，进度环 + 超支/不足提示。
- **周期报告**：自动生成月报/年报（时间分配、Top 活动、趋势、空白率、目标达成、复盘摘录），支持打印/PDF 与复制摘要（2026-12-31 已落地，见 `web/src/views/ReportView.vue`）。
- **PWA**：`manifest.json` + Service Worker，添加到主屏，断网可打开并记录。
- **每日一句复盘**：日期维度一句话总结，与时间轴绑定显示（记录页底部，kind = note，id 为 review-YYYY-MM-DD）。
- **自动备份**：容器内每日 `VACUUM INTO` 生成快照到 `/data/backups`，保留 30 天。

---

## 5. 部署形态（三版一致）

```yaml
services:
  mytime:
    image: mytime:latest        # Go 静态编译，内嵌前端
    container_name: mytime
    restart: unless-stopped
    ports: ["8080:8080"]
    environment:
      - TZ=Asia/Shanghai
      - JWT_SECRET=<改成随机串>
      - DATA_DIR=/data
    volumes:
      - /volume1/docker/mytime:/data   # NAS 上的持久化目录
```

实际飞牛 NAS 落地采用「本地交叉编译静态二进制 + alpine:3.20 容器」方案：`18080:8080`、挂载 `/vol2/1000/DOCKER/mytime:/app`、`DATA_DIR=/app/data`、`sh /app/run.sh` 启动；详见 `README.md` 方式 B。

NAS 反代：`https://time.你的域名.com` → `http://NAS内网IP:18080`，开启 HTTPS 并带 `X-Forwarded-Proto: https`（Cookie Secure 标记依赖它）。PWA 与 Cookie 鉴权依赖 HTTPS，务必启用。

## 6. API 概要（已落地）

```
GET  /api/health                     健康检查 {ok, time}
POST /api/auth/register | /api/auth/login | /api/auth/logout | /api/auth/password
GET  /api/auth/me                    未登录返回 200 {authenticated:false}
POST /api/sync                       {since, changes} → {rev, accepted, rejected, invalid, changes, serverAt}
GET  /api/export?format=csv|json     导出 JSON 备份 / CSV 明细
POST /api/import                     导入 JSON 备份 → {imported, skipped}
```

统计聚合全部在前端本地算（数据量级个人用几年也就几万条），服务端只做同步、导出与导入，Go 侧保持极简。

## 7. 风险与建议

| 风险 | 说明 | 对策 |
| --- | --- | --- |
| 离线同步冲突 | 手机离线记了几条，同时电脑也改 | 记录级 LWW + 冲突提示；计时器只存本地 |
| 多用户越权 | 接口漏 `user_id` 校验 | 中间件统一注入当前用户，所有查询强制带 `user_id` |
| SQLite 并发 | 多端同时写 | 开 WAL 模式，单进程串行写，个人规模无压力 |
| HTTPS 未就绪 | Cookie/PWA 依赖 | 部署文档把反代配置写清楚 |
| 范围膨胀 | P1/P2 一次性做完周期长 | 按 V1→V2→V3 分三次交付，每次都能独立用 |

**建议路线**：V1 先跑通（1 个短周期），用真实记录数据验证交互手感 → 再上 V2（正式形态）→ V3 按需补。

---

## 8. 决策确认与遗留事项

1. 开工版本：**V2 标准版**（已实现并上线 NAS，2026-12-25）。
2. NAS 反代：容器 `18080` 已就绪；域名 + HTTPS 反代由用户在 NAS 侧配置，须带 `X-Forwarded-Proto: https`。
3. 自助注册：默认关闭（`ALLOW_REGISTER=false`），首个账号注册后自动关闭；`ALLOW_REGISTER=true` 可临时放开。
