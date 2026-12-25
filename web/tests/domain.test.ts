import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Entity, RecordData } from '../src/types'
import { computeBackfillRange } from '../src/utils/backfill'
import { canonicalRecords, checkRange, isValidRange, normalizeRange, overlappedIds, resolveConflict, unionMs } from '../src/utils/record'
import { clipRecords, dailySeries, gapsOf, totalMs } from '../src/utils/stats'
import { MIN, addDays, calibrateOffset, fromLocalInput, rangeOf, shift, startOfDay, startOfNextDay } from '../src/utils/time'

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
