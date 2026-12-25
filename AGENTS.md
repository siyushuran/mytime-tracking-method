# mytime

Go 单二进制 + Vue 3 内嵌前端，SQLite 存 NAS，离线优先多端同步。V2 标准版已上线（2026-12-25）。

## Commands

- 后端：`go test ./... && go build ./...`
- 前端：`cd web && npm run typecheck && npm run test && npm run build`（产物写 `internal/webui/dist`）
- Windows 构建：若 `vite build` 报 esbuild `Access is denied`，前置 `TMP="$PWD/.tmp" TEMP="$PWD/.tmp" TMPDIR="$PWD/.tmp"`。
- NAS 交叉编译：`CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/mytime-linux-amd64 .`

## Architecture

- `internal/store`：`users` + 通用 `entities(kind, data JSON, updated_at, deleted, rev)`；服务端只做同步/导出/导入，统计全在前端。
- `internal/server`：路由、bcrypt + HMAC JWT（httpOnly Cookie）、静态资源 embed。
- `web/src/utils/record.ts`：分钟精度规范型唯一闸门，读/写/判同源；`data.save('record')` 强制门禁。
- `web/src/utils/time.ts` / `stats.ts` / `backfill.ts`：日历运算、并集统计、补记降级策略。
- 权威文档：`README.md`（部署/环境变量）、`docs/backfill-requirement.md`（L0–L3 领域规格 + 37 条 AC）、`docs/plans.md`（三版设计）。

## Things That Will Bite You

- 记录时间戳必须分钟精度、左闭右开；绕过 `normalizeRange` / `gateRecord` 会造成端点相接误判重叠、顺延不足 1 分钟。
- 自然日边界是日历运算，不是时长运算：用 `addDays` / `addMonths` / `startOfNextDay`，禁止 `ts + n * DAY`。
- 同步冲突按 `updatedAt` LWW；`rev` 只是增量拉取水位线。非法 record id 必须经 `invalid` 回传，禁止静默丢弃。
- 时钟偏差 > 5 分钟不信任服务端，改用本机时钟（`calibrateOffset` / `MAX_CLOCK_SKEW`）。
- `JWT_SECRET` 必须固定；反代需带 `X-Forwarded-Proto: https`，否则 Cookie Secure 会导致反复掉登录。
- Git Bash 下 `fnos-cli` 传 `/vol2/...` 会被 MSYS 路径转换破坏，改用 PowerShell 调用 `fnos-cli.cmd`。

## Don't

- 不要在服务端做统计聚合或重叠校验（重叠是软偏好，跨端并发允许且须可见可修）。
- 不要静默修改用户显式填写的结束时间；系统默认值可对齐，用户输入只能阻断并给能通过校验的候选。
- 不要提交 `.env`、`*.db`、根目录 `dist/`（交叉编译产物）。
