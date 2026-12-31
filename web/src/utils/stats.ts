import type { Entity, RecordData } from '../types'
import { canonicalRecords, isValidRange, unionMs } from './record'
import { MIN, addMonths, startOfDay, startOfMonth, startOfNextDay } from './time'

export interface Clip {
  id: string
  activity: string
  categoryId: string
  tagIds: string[]
  note: string
  start: number
  end: number
  src: Entity<RecordData>
}

/** 有效记录：起止为有限时间戳且结束晚于开始。 */
export function isValidRecord(r: Entity<RecordData>): boolean {
  return isValidRange(r?.data?.start, r?.data?.end)
}

/**
 * 把记录裁剪到 [from, to) 区间内，跨区间记录按交集算。
 * 输入先过 canonicalRecords：即使调用方传了未归一化的原始记录，
 * 裁剪结果也与显示、判定保持同一精度。
 */
export function clipRecords(records: Entity<RecordData>[], from: number, to: number): Clip[] {
  const out: Clip[] = []
  for (const r of canonicalRecords(records)) {
    const s = Math.max(r.data.start, from)
    const e = Math.min(r.data.end, to)
    if (e <= s) continue
    out.push({
      id: r.id,
      activity: r.data.activity || '',
      categoryId: r.data.categoryId || '',
      tagIds: Array.isArray(r.data.tagIds) ? r.data.tagIds : [],
      note: r.data.note || '',
      start: s,
      end: e,
      src: r
    })
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id))
}

export interface Gap {
  start: number
  end: number
  ms: number
}

/**
 * 未记录的空档（>= minMs）。
 *
 * minMs 是**展示阈值**（时间线上不显示几分钟的碎空白，见 AC-25），不是统计阈值：
 * 统计口径必须用 unrecordedMs，否则 3 分钟空白既不显示也不计入「未记录」，
 * 「已记录 + 未记录 == 区间总长」在存在碎空白时就不成立了。
 */
export function gapsOf(clips: Clip[], from: number, to: number, minMs = 5 * MIN): Gap[] {
  const gaps: Gap[] = []
  let cursor = from
  for (const c of clips) {
    if (c.start - cursor >= minMs) gaps.push({ start: cursor, end: c.start, ms: c.start - cursor })
    cursor = Math.max(cursor, c.end)
  }
  if (to - cursor >= minMs) gaps.push({ start: cursor, end: to, ms: to - cursor })
  return gaps
}

/**
 * 统计口径的未记录时长：区间总长减去并集覆盖，与展示阈值无关。
 * 与 totalMs 同源（都用并集），保证「已记录 + 未记录 == 区间总长」恒成立。
 */
export function unrecordedMs(clips: Clip[], from: number, to: number): number {
  if (to <= from) return 0
  return Math.max(0, to - from - unionMs(clips))
}

export interface Bucket {
  key: string
  ms: number
  pct: number
  count: number
}

/**
 * 按分类聚合（投入时长口径：相加）。
 *
 * ms 是各分类时长相加，重叠时段会被两条记录各算一次，因此相加之和可能大于并集覆盖
 * （totalMs）。pct 的分母就是这个相加之和，所以 **pct 之和恒为 1**；
 * 「同一时段被两件事同时占据」体现在 ms 之和 > totalMs 上，而不是 pct 之和 > 1。
 * 覆盖率（coverage）另用并集计算，两者口径不同，界面上分别标注。
 */
export function byCategory(clips: Clip[]): Bucket[] {
  const m = new Map<string, { ms: number; count: number }>()
  let total = 0
  for (const c of clips) {
    const d = c.end - c.start
    total += d
    const cur = m.get(c.categoryId) || { ms: 0, count: 0 }
    cur.ms += d
    cur.count++
    m.set(c.categoryId, cur)
  }
  return [...m.entries()]
    .map(([key, v]) => ({ key, ms: v.ms, count: v.count, pct: total ? v.ms / total : 0 }))
    .sort((a, b) => b.ms - a.ms)
}

export function byActivity(
  clips: Clip[],
  categoryId?: string,
  limit = 10,
  categoryNames: Record<string, string> = {}
): Bucket[] {
  const m = new Map<string, { ms: number; count: number }>()
  let total = 0
  for (const c of clips) {
    if (categoryId && c.categoryId !== categoryId) continue
    const d = c.end - c.start
    total += d
    const name = c.activity.trim() || categoryNames[c.categoryId] || '未分类'
    const cur = m.get(name) || { ms: 0, count: 0 }
    cur.ms += d
    cur.count++
    m.set(name, cur)
  }
  return [...m.entries()]
    .map(([key, v]) => ({ key, ms: v.ms, count: v.count, pct: total ? v.ms / total : 0 }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, limit)
}

export function byTag(clips: Clip[]): Bucket[] {
  const m = new Map<string, number>()
  for (const c of clips) for (const t of c.tagIds) m.set(t, (m.get(t) || 0) + (c.end - c.start))
  const total = [...m.values()].reduce((a, b) => a + b, 0)
  return [...m.entries()]
    .map(([key, ms]) => ({ key, ms, pct: total ? ms / total : 0, count: 0 }))
    .sort((a, b) => b.ms - a.ms)
}

/** 每日时长序列（趋势图用）。 */
export interface DayPoint {
  day: number
  total: number
  byCat: Record<string, number>
}

/**
 * 每日时长序列（趋势图用）。
 *
 * 三个必须成立的性质：
 * 1. **日边界用日历运算**（startOfNextDay），不用 `from + i * DAY` —— 夏令时周是 167h/169h，
 *    用 DAY 推算会让桶日期整体偏移 1 小时，切换日之后的记录落进前一天。
 * 2. **跨天记录按自然日切分**，每天只算自己那一段（旧实现整体归到起始日，
 *    违反「每日统计计入各自自然日」）。
 * 3. **total 用并集**，与 totalMs / gapsOf 同源，重叠不会凭空多出时长。
 *
 * byCat 保持相加（投入时长口径）：重叠时各分类之和 > total，堆叠柱高因此可能超过
 * 「已记录」。这是有意的 —— 趋势图看的是投入构成，覆盖时长另由 total 表达。
 */
export function dailySeries(clips: Clip[], from: number, to: number): DayPoint[] {
  const sorted = [...clips].sort((a, b) => a.start - b.start)
  const pts: DayPoint[] = []
  let i = 0
  for (let day = from; day < to; day = startOfNextDay(day)) {
    const dayEnd = Math.min(startOfNextDay(day), to)
    // 已完全落在今天之前的记录不再回头看
    while (i < sorted.length && sorted[i].end <= day) i++
    const bucket: Clip[] = []
    for (let j = i; j < sorted.length && sorted[j].start < dayEnd; j++) {
      const c = sorted[j]
      const s = Math.max(c.start, day)
      const e = Math.min(c.end, dayEnd)
      if (e > s) bucket.push({ ...c, start: s, end: e })
    }
    const byCat: Record<string, number> = {}
    for (const c of bucket) byCat[c.categoryId] = (byCat[c.categoryId] || 0) + (c.end - c.start)
    pts.push({ day, total: unionMs(bucket), byCat })
  }
  return pts
}

/**
 * 每月时长序列（年报趋势用）。性质与 dailySeries 相同：
 * 月边界用日历运算（startOfMonth/addMonths），跨月记录按月切分，total 用并集。
 */
export function monthlySeries(clips: Clip[], from: number, to: number): DayPoint[] {
  const sorted = [...clips].sort((a, b) => a.start - b.start)
  const pts: DayPoint[] = []
  let i = 0
  for (let month = startOfMonth(from); month < to; month = addMonths(month, 1)) {
    const monthEnd = Math.min(addMonths(month, 1), to)
    while (i < sorted.length && sorted[i].end <= month) i++
    const bucket: Clip[] = []
    for (let j = i; j < sorted.length && sorted[j].start < monthEnd; j++) {
      const c = sorted[j]
      const s = Math.max(c.start, month)
      const e = Math.min(c.end, monthEnd)
      if (e > s) bucket.push({ ...c, start: s, end: e })
    }
    const byCat: Record<string, number> = {}
    for (const c of bucket) byCat[c.categoryId] = (byCat[c.categoryId] || 0) + (c.end - c.start)
    pts.push({ day: month, total: unionMs(bucket), byCat })
  }
  return pts
}

/**
 * 区间并集时长：重叠部分只算一次。
 * 与 gapsOf 的扫描方式同源（都用「推进到最远右端」），保证
 * 「已记录 + 未记录 == 区间总长」在存在重叠时依然成立。
 */
export function totalMs(clips: Clip[]): number {
  return unionMs(clips)
}

/**
 * 当日已记录占比的分母：到当前时刻为止（未来时间不算空白）。
 * now 必须由调用方传入校准后的时刻 —— 用裸 Date.now() 会让空白段右边界
 * 与补记的 limit 判定不一致，时钟偏差下出现「可点空白但保存被拦」。
 */
export function dayCoverageEnd(from: number, to: number, now: number = Date.now()): number {
  if (now >= to) return to
  if (now <= from) return from
  return now
}

export { startOfDay }
