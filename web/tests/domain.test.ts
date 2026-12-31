import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Entity, RecordData } from '../src/types'
import { cardSpec, daysCovered, editionOf, fmtCardDuration, fmtNo, nextEdition, stableNo } from '../src/utils/card'
import { computeBackfillRange } from '../src/utils/backfill'
import { layoutDayBlocks, minuteOfDayIn, minuteToTs, minuteToY, yToMinute } from '../src/utils/calendar'
import { canonicalRecords, checkRange, isValidRange, normalizeRange, overlappedIds, planTimerRanges, prepareRecord, resolveConflict, unionMs } from '../src/utils/record'
import { clipRecords, dailySeries, gapsOf, byCategory, monthlySeries, totalMs, unrecordedMs } from '../src/utils/stats'
import { keysToClear, nextStamp } from '../src/utils/sync'
import {
  MIN,
  addDays,
  calibrateOffset,
  fromLocalInput,
  fromTimeInput,
  isNextDay,
  rangeOf,
  shift,
  startOfDay,
  startOfNextDay,
  toTimeInput
} from '../src/utils/time'

/** 本地时间构造，测试结果不依赖运行机器的时区。 */
const at = (y: number, m: number, d: number, h = 0, mi = 0, s = 0, ms = 0) =>
  new Date(y, m - 1, d, h, mi, s, ms).getTime()

let seq = 0
const rec = (start: number, end: number, id = `r${++seq}`): Entity<RecordData> => ({
  key: `record:${id}`,
  id,
  kind: 'record',
  data: { activity: '', categoryId: 'c1', tagIds: [], start, end },
  updatedAt: 0,
  deleted: false
})

const NOW = at(2026, 12, 25, 10, 0, 0)
const DAY = at(2026, 12, 25)

// ---------- 规范型 ----------

test('floor 对端点相接的链是封闭的', () => {
  const a = normalizeRange(at(2026, 12, 25, 9, 0, 0), at(2026, 12, 25, 10, 0, 47, 321))
  const b = normalizeRange(at(2026, 12, 25, 10, 0, 47, 321), at(2026, 12, 25, 10, 30, 12))
  assert.equal(a.end, b.start, '相接端点归一化后必须仍然相接')
})

test('归一化消解亚分钟重叠，链不断开', () => {
  // 原始数据里 10:00:30–10:00:47 有 17 秒重叠
  const list = canonicalRecords([
    rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0, 47)),
    rec(at(2026, 12, 25, 10, 0, 30), at(2026, 12, 25, 11, 0))
  ])
  const first = list[0]
  const second = list[1]
  assert.equal(first.data.end, second.data.start, '归一化后首尾相接、不再重叠')
})

test('归一化后不足 1 分钟的记录视为无效', () => {
  assert.equal(canonicalRecords([rec(at(2026, 12, 25, 10, 0, 10), at(2026, 12, 25, 10, 0, 50))]).length, 0)
})

test('结构性不变量拒绝非有限值与倒挂区间', () => {
  assert.equal(isValidRange(NaN, 1), false)
  assert.equal(isValidRange(1, Infinity), false)
  assert.equal(isValidRange(2, 1), false)
  assert.equal(isValidRange(1, 2), true)
})

// ---------- 顺延补齐 ----------

test('AC-01 当天无记录：从 00:00 补到当前时刻', () => {
  const res = computeBackfillRange([], DAY, NOW)
  assert.ok(res.ok)
  assert.equal(res.range.start, at(2026, 12, 25, 0, 0))
  assert.equal(res.range.end, NOW)
  assert.equal(res.range.source, 'empty-day')
})

test('AC-02 顺延：起点承接上一条结束时间', () => {
  const res = computeBackfillRange([rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 8, 30))], DAY, NOW)
  assert.ok(res.ok)
  assert.equal(res.range.start, at(2026, 12, 25, 8, 30))
  assert.equal(res.range.end, NOW)
})

test('AC-02 回归：上一条带毫秒尾端时顺延不再被 V3 拦', () => {
  // 计时器入库的记录 end 带秒/毫秒，旧实现算出 12.7 秒直接被拦
  const tail = at(2026, 12, 25, 10, 0, 47, 321)
  const res = computeBackfillRange([rec(at(2026, 12, 25, 9, 0), tail)], DAY, at(2026, 12, 25, 10, 1, 20))
  assert.ok(res.ok)
  assert.ok(res.range.end - res.range.start >= MIN, `时长应 >= 1 分钟，实际 ${res.range.end - res.range.start}ms`)
  assert.equal(res.range.start, at(2026, 12, 25, 10, 0), '起点归一到分钟')
})

test('AC-16 未来日期：报「不能补记未来日期」', () => {
  const res = computeBackfillRange([], at(2026, 12, 26), NOW)
  assert.equal(res.ok, false)
  if (!res.ok) assert.equal(res.code, 'future-day')
})

test('AC-11 / AC-17 排满：now 过了午夜仍阻断', () => {
  const list = [rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 23, 0)), rec(at(2026, 12, 25, 23, 0), at(2026, 12, 26, 0, 0))]
  const res = computeBackfillRange(list, DAY, at(2026, 12, 26, 0, 10))
  assert.equal(res.ok, false)
  if (!res.ok) assert.equal(res.code, 'timeline-full')
})

test('AC-08 历史日期无记录：补满到次日零点，不报未来时间', () => {
  const res = computeBackfillRange([], at(2026, 12, 20), NOW)
  assert.ok(res.ok)
  assert.equal(res.range.start, at(2026, 12, 20, 0, 0))
  assert.equal(res.range.end, at(2026, 12, 21, 0, 0))
  assert.equal(checkRange(res.range.start, res.range.end, { now: NOW, records: [] }), null)
})

test('AC-04 空白段补记显式优先', () => {
  const list = [rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 8, 0)), rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0))]
  const gap = computeBackfillRange(list, DAY, NOW, { start: at(2026, 12, 25, 8, 0), end: at(2026, 12, 25, 9, 0) })
  assert.ok(gap.ok)
  assert.equal(gap.range.start, at(2026, 12, 25, 8, 0))
  assert.equal(gap.range.end, at(2026, 12, 25, 9, 0))
})

test('尾端紧贴当前时刻：降级到最大空白段，而不是打开注定失败的表单', () => {
  // 尾端 = now = 10:00，顺延出来的区间必然被 V3/V4 拦死（旧实现给一个 start==end 的死表单）
  const list = [rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 8, 0)), rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0))]
  const res = computeBackfillRange(list, DAY, NOW)
  assert.ok(res.ok)
  assert.equal(res.range.source, 'gap-fallback')
  assert.equal(res.range.start, at(2026, 12, 25, 8, 0))
  assert.equal(res.range.end, at(2026, 12, 25, 9, 0))
  // 降级结果本身必须能通过校验
  assert.equal(checkRange(res.range.start, res.range.end, { now: NOW, records: canonicalRecords(list) }), null)
})

test('尾端紧贴当前时刻且无空白：阻断并给出可执行动作', () => {
  const list = [rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 10, 0))]
  const res = computeBackfillRange(list, DAY, NOW)
  assert.equal(res.ok, false)
  if (res.ok) return
  assert.equal(res.code, 'day-full')
  assert.equal(res.action, 'edit-last')
})

test('尾端有余量时仍然顺延，不降级', () => {
  const res = computeBackfillRange([rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 8, 30))], DAY, NOW)
  assert.ok(res.ok)
  assert.equal(res.range.source, 'append')
  assert.equal(res.range.start, at(2026, 12, 25, 8, 30))
})

test('AC-10 跨天记录裁剪后当天从 01:00 顺延', () => {
  const res = computeBackfillRange([rec(at(2026, 12, 24, 23, 30), at(2026, 12, 25, 1, 0))], DAY, NOW)
  assert.ok(res.ok)
  assert.equal(res.range.start, at(2026, 12, 25, 1, 0))
})

test('尾端越过当前时刻：报时间线已排到 XX:XX', () => {
  const res = computeBackfillRange([rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 11, 0))], DAY, NOW)
  assert.equal(res.ok, false)
  if (!res.ok) assert.equal(res.code, 'tail-ahead')
})

// ---------- 校验与冲突修正 ----------

test('AC-06 端点相接不算冲突', () => {
  const records = canonicalRecords([rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 8, 0))])
  assert.equal(checkRange(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 0), { now: NOW, records }), null)
})

test('AC-08 回归：显示相接的分钟值不再被判重叠', () => {
  // 上一条 end = 10:00:47，UI 显示 10:00；用户按显示填 10:00 起点
  const records = canonicalRecords([rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0, 47))])
  const ctx = { now: at(2026, 12, 25, 11, 0), records }
  assert.equal(checkRange(at(2026, 12, 25, 10, 0), at(2026, 12, 25, 10, 30), ctx), null)
})

test('AC-13 清空结束时间：不静默回填', () => {
  const issue = checkRange(at(2026, 12, 25, 9, 0), NaN, { now: NOW, records: [] })
  assert.equal(issue?.code, 'incomplete')
})

test('AC-15 尾端与当前时刻重合：提示可执行，不误报「填错了」', () => {
  const issue = checkRange(NOW, NOW, { now: NOW, records: [] })
  assert.equal(issue?.code, 'too-short')
  assert.match(issue!.message, /尾端重合/)
})

test('非尾端原因的区间过短：提示结束时间必须晚于开始时间', () => {
  const issue = checkRange(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 8, 0), { now: NOW, records: [] })
  assert.match(issue!.message, /结束时间必须晚于开始时间/)
})

test('AC-07 冲突修正只返回能通过校验的候选', () => {
  const records = canonicalRecords([rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 0))])
  const ctx = { now: NOW, records }
  const issue = checkRange(at(2026, 12, 25, 8, 30), at(2026, 12, 25, 9, 30), ctx)
  assert.equal(issue?.code, 'overlap')

  const fixes = resolveConflict(at(2026, 12, 25, 8, 30), at(2026, 12, 25, 9, 30), issue!.with, ctx)
  assert.ok(fixes.length > 0)
  for (const f of fixes) {
    assert.equal(checkRange(f.start, f.end, ctx), null, `候选「${f.label}」必须本身合法`)
  }
})

test('冲突修正不返回非法区间（旧实现「缩短到冲突起点」会造出 end <= start）', () => {
  const records = canonicalRecords([rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 0))])
  const ctx = { now: NOW, records }
  const fixes = resolveConflict(at(2026, 12, 25, 8, 30), at(2026, 12, 25, 9, 30), records[0], ctx)
  for (const f of fixes) assert.ok(f.end - f.start >= MIN, `候选「${f.label}」时长必须 >= 1 分钟`)
})

test('编辑态排除自身', () => {
  const r = rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 0), 'self')
  const records = canonicalRecords([r])
  assert.equal(checkRange(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 30), { now: NOW, records, selfId: 'self' }), null)
})

test('startOfDay 幂等，canonicalRecords 幂等', () => {
  const list = [rec(at(2026, 12, 25, 9, 0, 30), at(2026, 12, 25, 10, 0, 47))]
  const once = canonicalRecords(list)
  const twice = canonicalRecords(once)
  assert.deepEqual(
    once.map((r) => [r.data.start, r.data.end]),
    twice.map((r) => [r.data.start, r.data.end])
  )
  assert.equal(startOfDay(startOfDay(DAY)), startOfDay(DAY))
})

// ---------- 重叠是软偏好：统计必须对重叠鲁棒 ----------

test('并集时长：重叠部分只算一次', () => {
  assert.equal(unionMs([{ start: 0, end: 10 }, { start: 5, end: 15 }]), 15)
  assert.equal(unionMs([{ start: 0, end: 10 }, { start: 10, end: 20 }]), 20, '端点相接不重复计')
  assert.equal(unionMs([{ start: 0, end: 10 }, { start: 2, end: 5 }]), 10, '完全包含只算外层')
  assert.equal(unionMs([]), 0)
})

test('已记录 + 未记录 == 区间总长（重叠时依然成立）', () => {
  const clips = [
    { id: 'a', activity: '', categoryId: 'c', tagIds: [], note: '', start: at(2026, 12, 25, 8, 0), end: at(2026, 12, 25, 10, 0), src: rec(0, 1) },
    { id: 'b', activity: '', categoryId: 'c', tagIds: [], note: '', start: at(2026, 12, 25, 9, 30), end: at(2026, 12, 25, 11, 0), src: rec(0, 1) }
  ]
  const from = at(2026, 12, 25, 0, 0)
  const to = at(2026, 12, 26, 0, 0)
  const recorded = totalMs(clips)
  const unrecorded = gapsOf(clips, from, to).reduce((a, g) => a + g.ms, 0)
  assert.equal(recorded + unrecorded, to - from, '重叠 30 分钟时不能凭空多出 30 分钟')
})

test('overlappedIds 找出跨设备并发引入的重叠对', () => {
  const ids = overlappedIds(
    canonicalRecords([
      rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 10, 0), 'a'),
      rec(at(2026, 12, 25, 9, 30), at(2026, 12, 25, 11, 0), 'b'),
      rec(at(2026, 12, 25, 11, 0), at(2026, 12, 25, 12, 0), 'c')
    ])
  )
  assert.deepEqual([...ids].sort(), ['a', 'b'], '端点相接的 c 不算重叠')
})

test('无重叠时 overlappedIds 为空', () => {
  const ids = overlappedIds(
    canonicalRecords([
      rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 0), 'a'),
      rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0), 'b')
    ])
  )
  assert.equal(ids.size, 0)
})

// ---------- P1：不能静默修正用户输入的值 ----------

test('显式 end 不被下一条记录静默截断', () => {
  const list = [rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 9, 30))]
  // 用户手填 [09:10, 09:20)，中间夹着已有记录 —— 必须原样交给表单由 V6 阻断，
  // 而不是悄悄改成 [09:10, 09:15)
  const res = computeBackfillRange(list, DAY, NOW, { start: at(2026, 12, 25, 9, 10), end: at(2026, 12, 25, 9, 20) })
  assert.ok(res.ok)
  assert.equal(res.range.end, at(2026, 12, 25, 9, 20), '显式 end 必须原样保留')
  assert.equal(res.range.clippedByNext, false)
  // 表单会正确阻断，而不是保存一个被改过的区间
  const issue = checkRange(res.range.start, res.range.end, { now: NOW, records: canonicalRecords(list) })
  assert.equal(issue?.code, 'overlap')
})

test('默认 end 仍然静默对齐下一条记录', () => {
  const list = [rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 8, 0)), rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 9, 30))]
  const res = computeBackfillRange(list, DAY, at(2026, 12, 25, 10, 0), { start: at(2026, 12, 25, 8, 0) })
  assert.ok(res.ok)
  assert.equal(res.range.end, at(2026, 12, 25, 9, 0), '系统填的 end 可以静默对齐')
  assert.equal(res.range.clippedByNext, true)
})

// ---------- 分钟精度：输入不得带入秒 ----------

test('fromLocalInput 拒绝带秒的输入', () => {
  assert.equal(fromLocalInput('2026-12-25T10:00:30'), NaN, '秒会破坏分钟精度的规范型')
  assert.equal(fromLocalInput(''), NaN)
  assert.equal(fromLocalInput('2026-12-25T10:00'), at(2026, 12, 25, 10, 0))
})

// ---------- 自然日边界是日历运算，不是时长运算 ----------

test('rangeOf(week) 的右边界是下周一本地零点', () => {
  const [from, to] = rangeOf('week', DAY)
  assert.equal(from, startOfDay(from))
  assert.equal(to, startOfDay(to))
  assert.equal(to, addDays(from, 7), '必须用日历加 7 天，不能 from + 7 * DAY')
  assert.equal(startOfNextDay(addDays(from, 6)), to)
})

test('shift(month) 日期夹到目标月长度内，不溢出跳月', () => {
  const jan31 = at(2026, 1, 31)
  const feb = shift('month', jan31, 1)
  assert.equal(feb, at(2026, 2, 28), '1 月 31 日 + 1 月应落在 2 月 28 日，而不是 3 月 3 日')
  assert.equal(new Date(feb).getMonth(), 1, '必须仍在 2 月')
  // 闰年
  assert.equal(shift('month', at(2028, 1, 31), 1), at(2028, 2, 29))
})

test('shift 恒返回本地零点', () => {
  for (const p of ['day', 'week', 'month'] as const) {
    for (const dir of [1, -1] as const) {
      assert.equal(shift(p, at(2026, 12, 25, 13, 45), dir), startOfDay(shift(p, at(2026, 12, 25, 13, 45), dir)))
    }
  }
})

test('dailySeries 跨天记录按自然日切分', () => {
  const clips = clipRecords(
    [rec(at(2026, 12, 21, 23, 0), at(2026, 12, 22, 1, 0))],
    at(2026, 12, 21, 0, 0),
    at(2026, 12, 23, 0, 0)
  )
  const pts = dailySeries(clips, at(2026, 12, 21, 0, 0), at(2026, 12, 23, 0, 0))
  assert.equal(pts.length, 2)
  assert.equal(pts[0].total, 60 * MIN, '周一只算 23:00–24:00')
  assert.equal(pts[1].total, 60 * MIN, '周二只算 00:00–01:00')
})

test('dailySeries 桶边界恒为本地零点且首尾相接', () => {
  const from = at(2026, 12, 21, 0, 0)
  const to = at(2026, 12, 28, 0, 0)
  const pts = dailySeries([], from, to)
  assert.equal(pts.length, 7)
  for (let i = 0; i < pts.length; i++) {
    assert.equal(pts[i].day, startOfDay(pts[i].day), '桶起点必须是本地零点')
    if (i > 0) assert.equal(pts[i].day, startOfNextDay(pts[i - 1].day), '桶必须按日历相接')
  }
  assert.equal(pts[0].day, from)
})

test('dailySeries 的 total 用并集，重叠不重复计入', () => {
  const clips = clipRecords(
    [
      rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 10, 0), 'a'),
      rec(at(2026, 12, 25, 9, 30), at(2026, 12, 25, 11, 0), 'b')
    ],
    at(2026, 12, 25, 0, 0),
    at(2026, 12, 26, 0, 0)
  )
  const pts = dailySeries(clips, at(2026, 12, 25, 0, 0), at(2026, 12, 26, 0, 0))
  assert.equal(pts[0].total, 180 * MIN, '8:00–11:00 并集 3 小时，不是相加的 3.5 小时')
})

// ---------- 时钟校准 ----------

test('calibrateOffset 用往返中点补偿单向延迟', () => {
  // t0=1000 发出，t1=1200 收到（rtt=200），服务端在往返中点时刻读到 1100
  const cal = calibrateOffset(1100, 1000, 1200)
  assert.equal(cal.skew, 0)
  assert.equal(cal.offset, 0)
  assert.equal(cal.skewed, false)
})

test('calibrateOffset 在偏差小于 5 分钟时生效', () => {
  const cal = calibrateOffset(1100 + 4 * MIN, 1000, 1200)
  assert.equal(cal.offset, 4 * MIN)
  assert.equal(cal.skewed, false)
})

test('calibrateOffset 偏差超过 5 分钟则归零改用本机时钟', () => {
  const cal = calibrateOffset(1100 + 6 * MIN, 1000, 1200)
  assert.equal(cal.offset, 0, '不信任服务端，offset 归零')
  assert.equal(cal.skew, 6 * MIN, '原始偏差保留供诊断与提示')
  assert.equal(cal.skewed, true)
  // 反向同样适用（服务端时钟慢）
  assert.equal(calibrateOffset(1100 - 6 * MIN, 1000, 1200).skewed, true)
  // 恰好 5 分钟不算越界
  assert.equal(calibrateOffset(1100 + 5 * MIN, 1000, 1200).skewed, false)
})

test('calibrateOffset 修正了旧实现的半个 RTT 偏差', () => {
  // 服务端真实偏移为 0，往返 400ms：旧实现 serverAt - t1 会少算 200ms
  const t0 = 100_000
  const t1 = 100_400
  const serverAt = (t0 + t1) / 2 // 真实偏移 0
  assert.equal(calibrateOffset(serverAt, t0, t1).skew, 0)
  assert.equal(serverAt - t1, -200, '旧公式 serverAt - Date.now() 偏 200ms')
})

// ---------- 进行中的计时作为保留区间 ----------

const RUNNING = [{ start: at(2026, 12, 25, 9, 30), end: Number.MAX_SAFE_INTEGER, label: '进行中的计时' }]

test('编辑会撞上计时的区间被阻断', () => {
  const issue = checkRange(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 10, 0), {
    now: NOW,
    records: [],
    reserved: RUNNING
  })
  assert.equal(issue?.code, 'overlap')
  assert.match(issue!.message, /进行中的计时/)
  assert.doesNotMatch(issue!.message, /–/, '保留区间右端点无限，不能套用 HH:MM–HH:MM 格式')
})

test('编辑计时起点之前的记录照常放行', () => {
  assert.equal(
    checkRange(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 30), {
      now: NOW,
      records: [],
      reserved: RUNNING
    }),
    null,
    'end 恰好等于计时起点：端点相接不算冲突'
  )
})

test('保留区间的修正候选只有「往回缩」，且本身合法', () => {
  const ctx = { now: NOW, records: [], reserved: RUNNING }
  const issue = checkRange(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 10, 0), ctx)!
  const fixes = resolveConflict(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 10, 0), issue.with, ctx)
  assert.equal(fixes.length, 1, '右端点无限，「承接其后」无意义，只保留往回缩')
  assert.equal(fixes[0].end, at(2026, 12, 25, 9, 30))
  assert.equal(checkRange(fixes[0].start, fixes[0].end, ctx), null, '候选必须本身合法')
})

test('计时器区间与已有记录重叠时，编辑不被 reserved 二次拦死', () => {
  // 打开表单时区间已与计时重叠 → ctx 不传 reserved（RecordSheet 依 opened 判定），
  // 否则停止计时被 V6 拦、编辑修复也被拦，用户无路可走。
  const records = canonicalRecords([rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 11, 0), 'a')])
  const timerStart = at(2026, 12, 25, 9, 30)
  const alreadyOverlapping = at(2026, 12, 25, 11, 0) > timerStart
  assert.equal(alreadyOverlapping, true)
  const ctx = { now: NOW, records, selfId: 'a', reserved: alreadyOverlapping ? undefined : RUNNING }
  // 缩短到计时起点之前可以保存
  assert.equal(checkRange(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 30), ctx), null)
})

// ---------- 日历网格 ----------

test('次日零点映射为 1440 分钟而非 0', () => {
  const day = at(2026, 12, 25)
  assert.equal(minuteOfDayIn(at(2026, 12, 25, 0, 0), day), 0)
  assert.equal(minuteOfDayIn(at(2026, 12, 25, 23, 45), day), 1425)
  assert.equal(minuteOfDayIn(at(2026, 12, 26, 0, 0), day), 1440)
  assert.equal(minuteToTs(day, 1440), at(2026, 12, 26, 0, 0))
  assert.equal(minuteToTs(day, 615), at(2026, 12, 25, 10, 15))
})

test('墙钟分钟与像素互转按 15 分钟吸附并夹在当天内', () => {
  assert.equal(minuteToY(60, 48), 48)
  assert.equal(yToMinute(48, 48), 60)
  assert.equal(yToMinute(48 * 1.1, 48), 60, '不超过半格应吸附到 60 分')
  assert.equal(yToMinute(48 * 1.13, 48), 75, '超过半格应吸附到 75 分')
  assert.equal(yToMinute(-100, 48), 0)
  assert.equal(yToMinute(99999, 48), 1440)
})

test('重叠簇并排泳道，非重叠簇复用第 0 泳道', () => {
  const items = [
    { start: 60, end: 180 },  // .cluster A lane 0
    { start: 120, end: 240 }, // cluster A lane 1
    { start: 180, end: 300 }, // cluster A lane 0（与上一条端点相接不重叠）
    { start: 600, end: 660 }, // cluster B lane 0
    { start: 610, end: 670 }  // cluster B lane 1
  ]
  const laid = layoutDayBlocks(items)
  assert.equal(laid.length, 5)
  assert.deepEqual(laid.slice(0, 3).map((b) => [b.lane, b.lanes]), [[0, 2], [1, 2], [0, 2]])
  assert.deepEqual(laid.slice(3).map((b) => [b.lane, b.lanes]), [[0, 2], [1, 2]])
})

test('单个无重叠记录独占整列宽度', () => {
  const laid = layoutDayBlocks([{ start: 0, end: 60 }, { start: 60, end: 120 }])
  assert.deepEqual(laid.map((b) => [b.lane, b.lanes]), [[0, 1], [0, 1]])
})

// ---------- 时间输入框（只显示时分） ----------

test('HH:mm 解析到锚点日，次日开关平移一天', () => {
  const day = at(2026, 12, 25)
  assert.equal(fromTimeInput(day, '23:30'), at(2026, 12, 25, 23, 30))
  assert.equal(fromTimeInput(day, '00:30', true), at(2026, 12, 26, 0, 30))
  assert.equal(fromTimeInput(at(2026, 12, 26, 8, 0), '09:15'), at(2026, 12, 26, 9, 15))
})

test('HH:mm 与时间戳往返一致，非法输入返回 NaN', () => {
  const day = at(2026, 12, 25)
  const ts = at(2026, 12, 25, 14, 5)
  assert.equal(fromTimeInput(day, toTimeInput(ts)), ts)
  assert.equal(toTimeInput(NaN), '')
  assert.ok(Number.isNaN(fromTimeInput(day, '')))
  assert.ok(Number.isNaN(fromTimeInput(day, '10:00:30')))
  assert.ok(Number.isNaN(fromTimeInput(day, '24:00')))
  assert.ok(Number.isNaN(fromTimeInput(day, '10:60')))
})

test('跨日判定按自然日，不依赖 24 小时时长', () => {
  assert.equal(isNextDay(at(2026, 12, 25, 23, 30), at(2026, 12, 26, 0, 30)), true)
  assert.equal(isNextDay(at(2026, 12, 25, 23, 30), at(2026, 12, 25, 23, 59)), false)
  assert.equal(isNextDay(NaN, at(2026, 12, 26, 0, 30)), false)
})

// ---------- 时间藏卡 ----------

test('藏家编号对同一用户名稳定，编号格式固定 4 位', () => {
  assert.equal(stableNo('alice'), stableNo('alice'))
  assert.notEqual(stableNo('alice'), stableNo('bob'))
  assert.ok(stableNo('alice') >= 1 && stableNo('alice') <= 9999)
  assert.match(fmtNo(14), /^No\. 0014$/)
})

test('卡面档位按累计时长划分，并给出下一档差值', () => {
  assert.equal(editionOf(0), 'silver')
  assert.equal(editionOf(99 * 60 * MIN), 'silver')
  assert.equal(editionOf(100 * 60 * MIN), 'platinum')
  assert.equal(editionOf(500 * 60 * MIN), 'gold')
  assert.deepEqual(nextEdition('silver'), { edition: 'platinum', hoursLeft: 100 })
  assert.equal(nextEdition('gold'), null)
  assert.equal(fmtCardDuration(128 * 60 * MIN + 40 * MIN), '128 小时 40 分')
  assert.equal(fmtCardDuration(40 * MIN), '40 分')
})

test('藏卡统计用并集时长与日历天数，跨日记录两端都计入', () => {
  const list = [
    { ...rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0)), data: { activity: '阅读', categoryId: 'c1', tagIds: [], start: at(2026, 12, 25, 9, 0), end: at(2026, 12, 25, 10, 0) } },
    { ...rec(at(2026, 12, 25, 9, 30), at(2026, 12, 25, 11, 0)), data: { activity: '写作', categoryId: 'c2', tagIds: [], start: at(2026, 12, 25, 9, 30), end: at(2026, 12, 25, 11, 0) } },
    { ...rec(at(2026, 12, 26, 23, 0), at(2026, 12, 27, 1, 0)), data: { activity: '阅读', categoryId: 'c1', tagIds: [], start: at(2026, 12, 26, 23, 0), end: at(2026, 12, 27, 1, 0) } }
  ]
  const spec = cardSpec('alice', list, { c1: { id: 'c1', kind: 'category', data: { name: '学习', color: '#000' }, updatedAt: 0, deleted: false } })
  assert.equal(spec.totalMs, 4 * 60 * MIN) // 2h 并集 + 2h 跨日
  assert.equal(spec.count, 3)
  assert.equal(spec.days, 3)
  assert.equal(daysCovered(list), 3)
  assert.equal(spec.since, at(2026, 12, 25))
  assert.equal(spec.topActivity, '阅读') // 1h + 2h > 写作 1.5h
  assert.equal(spec.topCategory, '学习')
  assert.equal(spec.edition, 'silver')
})

// ---------- 同步回执：丢更新的根因在「清 dirty 的条件」 ----------

test('同步期间编辑同一实体：保留 dirty，新修改才会被再次推送', () => {
  const pending = [{ key: 'record:a', updatedAt: 100 }]
  // 请求飞行途中用户又改了一次，版本前进到 200
  const current = () => ({ updatedAt: 200, dirty: true })
  const acked = new Set(['record:a'])
  assert.deepEqual(keysToClear(pending, current, acked, new Set()), [], '版本已变，不能清 dirty')
})

test('服务端已回执且版本未变：清 dirty', () => {
  const pending = [{ key: 'record:a', updatedAt: 100 }]
  const current = () => ({ updatedAt: 100, dirty: true })
  assert.deepEqual(keysToClear(pending, current, new Set(['record:a']), new Set()), ['record:a'])
})

test('服务端既没回传也没判非法：无回执，保留 dirty 等下次重推', () => {
  const pending = [{ key: 'category:c', updatedAt: 100 }]
  const current = () => ({ updatedAt: 100, dirty: true })
  assert.deepEqual(keysToClear(pending, current, new Set(), new Set()), [], '静默丢弃必须变成保留重推')
})

test('被判非法的条目清 dirty（避免每轮重推同一个被拒载荷），数据仍留在本地', () => {
  const pending = [{ key: 'category:c', updatedAt: 100 }]
  const current = () => ({ updatedAt: 100, dirty: true })
  assert.deepEqual(keysToClear(pending, current, new Set(), new Set(['category:c'])), ['category:c'])
})

test('本地已经不再 dirty 的条目不重复处理', () => {
  const pending = [{ key: 'record:a', updatedAt: 100 }]
  const current = () => ({ updatedAt: 100, dirty: false })
  assert.deepEqual(keysToClear(pending, current, new Set(['record:a']), new Set()), [])
})

test('时钟回拨时本地写入仍严格新于已知版本（否则删除会被服务端判为旧版本而复活）', () => {
  assert.equal(nextStamp(1000, 5000), 5001, '回拨后必须以已知版本 +1 胜出')
  assert.equal(nextStamp(9000, 5000), 9000, '正常时钟直接用 now')
  assert.equal(nextStamp(9000), 9000, '无已知版本时用 now')
})

// ---------- 合并下一条：校验必须排除被吞掉的那条 ----------

test('mergeNext 校验排除 next 本身，否则合并 100% 被判重叠', () => {
  const self = rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 0), 'self')
  const next = rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0), 'next')
  const records = canonicalRecords([self, next])
  const mergedStart = at(2026, 12, 25, 8, 0)
  const mergedEnd = at(2026, 12, 25, 10, 0)

  // 旧行为：不排除 next → 必然 overlap
  const withoutExclude = checkRange(mergedStart, mergedEnd, { now: NOW, records, selfId: 'self' })
  assert.equal(withoutExclude?.code, 'overlap', '不排除 next 时必然冲突（这正是旧实现的 bug）')

  // 修复后：排除 next，合并区间合法
  const withExclude = checkRange(mergedStart, mergedEnd, {
    now: NOW,
    records,
    selfId: 'self',
    excludeIds: ['next']
  })
  assert.equal(withExclude, null)
})

test('excludeIds 不影响对其他记录的重叠判定', () => {
  const self = rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 0), 'self')
  const next = rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0), 'next')
  const third = rec(at(2026, 12, 25, 10, 30), at(2026, 12, 25, 11, 0), 'third')
  const records = canonicalRecords([self, next, third])
  const issue = checkRange(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 11, 0), {
    now: at(2026, 12, 25, 12, 0),
    records,
    selfId: 'self',
    excludeIds: ['next']
  })
  assert.equal(issue?.code, 'overlap')
  assert.equal(issue?.with.id, 'third')
})

// ---------- 结构闸门（拆分预检） ----------

test('prepareRecord 归一化到分钟并拒绝不足 1 分钟的区间', () => {
  const out = prepareRecord({
    activity: '',
    categoryId: 'c',
    tagIds: [],
    start: at(2026, 12, 25, 10, 0, 30),
    end: at(2026, 12, 25, 10, 30, 12),
    note: ''
  })
  assert.equal(out.start, at(2026, 12, 25, 10, 0))
  assert.equal(out.end, at(2026, 12, 25, 10, 30))

  assert.throws(() =>
    prepareRecord({
      activity: '',
      categoryId: 'c',
      tagIds: [],
      start: at(2026, 12, 25, 10, 0, 10),
      end: at(2026, 12, 25, 10, 0, 50),
      note: ''
    })
  )
})

// ---------- 统计口径：展示阈值 ≠ 统计阈值 ----------

test('未记录时长用统计口径：碎空白不显示但必须计入', () => {
  const clips = clipRecords(
    [rec(at(2026, 12, 25, 0, 0), at(2026, 12, 25, 7, 58)), rec(at(2026, 12, 25, 8, 1), at(2026, 12, 25, 10, 0))],
    at(2026, 12, 25, 0, 0),
    at(2026, 12, 25, 10, 0)
  )
  const from = at(2026, 12, 25, 0, 0)
  const to = at(2026, 12, 25, 10, 0)
  // 展示：3 分钟空白不画条（AC-25）
  assert.equal(gapsOf(clips, from, to).length, 0)
  // 统计：已记录 + 未记录 == 区间总长
  assert.equal(totalMs(clips) + unrecordedMs(clips, from, to), to - from)
})

test('未记录时长在重叠时也不重复计（与并集同源）', () => {
  const clips = clipRecords(
    [
      rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 10, 0), 'a'),
      rec(at(2026, 12, 25, 9, 30), at(2026, 12, 25, 11, 0), 'b')
    ],
    at(2026, 12, 25, 0, 0),
    at(2026, 12, 25, 12, 0)
  )
  const from = at(2026, 12, 25, 0, 0)
  const to = at(2026, 12, 25, 12, 0)
  assert.equal(totalMs(clips) + unrecordedMs(clips, from, to), to - from)
})

test('byCategory 的 pct 之和恒为 1（分母就是相加之和）', () => {
  const clips = clipRecords(
    [
      rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 10, 0), 'a'),
      rec(at(2026, 12, 25, 9, 30), at(2026, 12, 25, 11, 0), 'b')
    ],
    at(2026, 12, 25, 0, 0),
    at(2026, 12, 25, 12, 0)
  )
  const buckets = byCategory(clips)
  const sum = buckets.reduce((a, b) => a + b.pct, 0)
  assert.ok(Math.abs(sum - 1) < 1e-9, `pct 之和 = ${sum}，应为 1`)
  // 相加之和大于并集覆盖：口径差异体现在 ms 上
  const additive = buckets.reduce((a, b) => a + b.ms, 0)
  assert.ok(additive > totalMs(clips), '重叠时相加之和必须大于并集')
})

// ---------- 计时停止求解 ----------

test('计时无冲突时原样保存，不需要确认', () => {
  const plan = planTimerRanges([{ start: at(2026, 12, 25, 9, 0, 20), end: at(2026, 12, 25, 9, 45, 40) }], {
    now: NOW,
    records: [rec(at(2026, 12, 25, 8, 0), at(2026, 12, 25, 9, 0))]
  })
  assert.equal(plan.needsConfirm, false)
  assert.deepEqual(plan.keep, [{ start: at(2026, 12, 25, 9, 0), end: at(2026, 12, 25, 9, 45), trimmed: false }])
  assert.equal(plan.dropped.length, 0)
})

test('计时与已有记录重叠时截短到冲突开始，并标记需要确认', () => {
  const plan = planTimerRanges([{ start: at(2026, 12, 25, 8, 30), end: at(2026, 12, 25, 10, 0) }], {
    now: NOW,
    records: [rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 9, 30))]
  })
  assert.equal(plan.needsConfirm, true)
  assert.deepEqual(plan.keep, [{ start: at(2026, 12, 25, 8, 30), end: at(2026, 12, 25, 9, 0), trimmed: true }])
})

test('冲突覆盖整段计时则丢弃该段，不足 1 分钟也丢弃', () => {
  const plan = planTimerRanges(
    [
      { start: at(2026, 12, 25, 9, 10), end: at(2026, 12, 25, 9, 50) },
      { start: at(2026, 12, 25, 8, 0, 10), end: at(2026, 12, 25, 8, 0, 50) }
    ],
    { now: NOW, records: [rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 10, 0))] }
  )
  assert.equal(plan.keep.length, 0)
  assert.equal(plan.dropped.length, 2)
  assert.equal(plan.needsConfirm, true)
  assert.ok(plan.dropped.some((d) => d.reason.includes('不足 1 分钟')))
  assert.ok(plan.dropped.some((d) => d.reason.includes('重叠')))
})

test('多段计时中只截短冲突段，其他段照常保留', () => {
  const plan = planTimerRanges(
    [
      { start: at(2026, 12, 25, 7, 0), end: at(2026, 12, 25, 8, 0) },
      { start: at(2026, 12, 25, 9, 30), end: at(2026, 12, 25, 10, 0) }
    ],
    { now: NOW, records: [rec(at(2026, 12, 25, 9, 0), at(2026, 12, 25, 9, 40))] }
  )
  assert.equal(plan.keep.length, 1)
  assert.equal(plan.keep[0].start, at(2026, 12, 25, 7, 0))
  assert.equal(plan.dropped.length, 1)
  assert.equal(plan.dropped[0].start, at(2026, 12, 25, 9, 30))
})

// ---------- 月报：按月分桶 ----------

test('monthlySeries 按月分桶且跨月记录被切到各自月份', () => {
  const from = at(2026, 1, 1)
  const to = at(2026, 3, 1)
  const clips = clipRecords(
    [
      rec(at(2026, 1, 31, 23, 0), at(2026, 2, 1, 1, 0)),
      rec(at(2026, 2, 10, 8, 0), at(2026, 2, 10, 10, 0))
    ],
    from,
    to
  )
  const pts = monthlySeries(clips, from, to)
  assert.equal(pts.length, 2, '1 月与 2 月各一个桶')
  assert.equal(pts[0].day, at(2026, 1, 1))
  assert.equal(pts[1].day, at(2026, 2, 1))
  // 跨月记录 1 月只算 1 小时
  assert.equal(pts[0].total, 60 * MIN)
  // 2 月包含跨月的 1 小时 + 2 小时
  assert.equal(pts[1].total, 3 * 60 * MIN)
  // 1 月 + 2 月并集 == 总记录并集
  assert.equal(pts.reduce((a, p) => a + p.total, 0), totalMs(clips))
})

test('monthlySeries 桶边界用日历月，不产生 31 天漂移', () => {
  const from = at(2026, 1, 15)
  const to = at(2026, 4, 1)
  const pts = monthlySeries([], from, to)
  assert.deepEqual(
    pts.map((p) => new Date(p.day).getMonth() + 1),
    [1, 2, 3]
  )
})
