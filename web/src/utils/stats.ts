import type { Entity, RecordData } from '../types'
import { DAY, MIN, startOfDay } from './time'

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

/** 把记录裁剪到 [from, to) 区间内，跨区间记录按交集算。 */
export function clipRecords(records: Entity<RecordData>[], from: number, to: number): Clip[] {
  const out: Clip[] = []
  for (const r of records) {
    const s = Math.max(r.data.start, from)
    const e = Math.min(r.data.end, to)
    if (e <= s) continue
    out.push({
      id: r.id,
      activity: r.data.activity,
      categoryId: r.data.categoryId,
      tagIds: r.data.tagIds || [],
      note: r.data.note || '',
      start: s,
      end: e,
      src: r
    })
  }
  return out.sort((a, b) => a.start - b.start)
}

export interface Gap {
  start: number
  end: number
  ms: number
}

/** 未记录的空档（>= minMs）。 */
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

export interface Bucket {
  key: string
  ms: number
  pct: number
  count: number
}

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

export function byActivity(clips: Clip[], categoryId?: string, limit = 10): Bucket[] {
  const m = new Map<string, { ms: number; count: number }>()
  let total = 0
  for (const c of clips) {
    if (categoryId && c.categoryId !== categoryId) continue
    const d = c.end - c.start
    total += d
    const name = c.activity.trim() || '（未命名）'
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

export function dailySeries(clips: Clip[], from: number, to: number): DayPoint[] {
  const days = Math.max(1, Math.round((to - from) / DAY))
  const pts: DayPoint[] = Array.from({ length: days }, (_, i) => ({
    day: from + i * DAY,
    total: 0,
    byCat: {}
  }))
  for (const c of clips) {
    const i = Math.floor((c.start - from) / DAY)
    if (i < 0 || i >= pts.length) continue
    const d = c.end - c.start
    pts[i].total += d
    pts[i].byCat[c.categoryId] = (pts[i].byCat[c.categoryId] || 0) + d
  }
  return pts
}

export function totalMs(clips: Clip[]): number {
  return clips.reduce((a, c) => a + (c.end - c.start), 0)
}

/** 当日已记录占比的分母：到当前时刻为止（未来时间不算空白）。 */
export function dayCoverageEnd(from: number, to: number): number {
  const now = Date.now()
  if (now >= to) return to
  if (now <= from) return from
  return now
}

export { startOfDay }
