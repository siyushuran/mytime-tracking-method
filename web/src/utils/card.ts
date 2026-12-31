import type { Category, Entity, RecordData } from '../types'
import { canonicalRecords, unionMs } from './record'
import { MIN, startOfDay, startOfNextDay } from './time'

export type Edition = 'silver' | 'platinum' | 'gold'

export interface CardSpec {
  name: string
  no: number
  edition: Edition
  role: string
  totalMs: number
  days: number
  count: number
  since: number
  topActivity: string
  topCategory: string
}

export const EDITIONS: Record<Edition, { label: string; role: string; minHours: number }> = {
  silver: { label: '雪银', role: '拾光者', minHours: 0 },
  platinum: { label: '月铂', role: '守时者', minHours: 100 },
  gold: { label: '夜金', role: '铸时者', minHours: 500 }
}

const TIERS: Edition[] = ['silver', 'platinum', 'gold']

/** FNV-1a 32 位：同一用户名在任何设备上得到同一个藏家编号。 */
export function stableNo(name: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return (h % 9999) + 1
}

export function fmtNo(no: number): string {
  return `No. ${String(no).padStart(4, '0')}`
}

export function editionOf(totalMs: number): Edition {
  const h = totalMs / (60 * MIN)
  if (h >= EDITIONS.gold.minHours) return 'gold'
  if (h >= EDITIONS.platinum.minHours) return 'platinum'
  return 'silver'
}

export function nextEdition(edition: Edition): { edition: Edition; hoursLeft: number } | null {
  const i = TIERS.indexOf(edition)
  if (i < 0 || i === TIERS.length - 1) return null
  const next = TIERS[i + 1]
  return { edition: next, hoursLeft: Math.max(0, EDITIONS[next].minHours - EDITIONS[edition].minHours) }
}

/** 展示用累计时长：128 小时 40 分 / 40 分 / 0 分 */
export function fmtCardDuration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / MIN))
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h === 0) return `${m} 分`
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`
}

/** 卡片副标用简短时长：128.7h */
export function fmtCardHours(ms: number): string {
  return `${(Math.max(0, ms) / (60 * MIN)).toFixed(1)} h`
}

/** 按自然日统计记录覆盖的天数（跨日记录两端都计入），用日历步进而非 24h 加法。 */
export function daysCovered(recs: Entity<RecordData>[]): number {
  const days = new Set<number>()
  for (const r of recs) {
    const last = startOfDay(r.data.end - 1)
    for (let d = startOfDay(r.data.start); d <= last; d = startOfNextDay(d)) days.add(d)
  }
  return days.size
}

/** 由全部有效记录生成卡面数据；时长用并集，重叠不重复计。 */
export function cardSpec(
  name: string,
  records: Entity<RecordData>[],
  categoryMap: Record<string, Entity<Category>> = {}
): CardSpec {
  const recs = canonicalRecords(records)
  const totalMs = unionMs(recs.map((r) => r.data))
  const act = new Map<string, number>()
  const cat = new Map<string, number>()
  let since = 0
  for (const r of recs) {
    const ms = r.data.end - r.data.start
    const a = r.data.activity.trim()
    if (a) act.set(a, (act.get(a) || 0) + ms)
    const c = r.data.categoryId
    if (c) cat.set(c, (cat.get(c) || 0) + ms)
    const day = startOfDay(r.data.start)
    if (!since || day < since) since = day
  }
  const topOf = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || ''
  const topCategoryId = topOf(cat)
  const edition = editionOf(totalMs)
  return {
    name: name || '匿名',
    no: stableNo(name || 'anonymous'),
    edition,
    role: EDITIONS[edition].role,
    totalMs,
    days: daysCovered(recs),
    count: recs.length,
    since,
    topActivity: topOf(act),
    topCategory: categoryMap[topCategoryId]?.data?.name || ''
  }
}

/** 复制用的分享文案（不含任何内网地址）。 */
export function cardCaption(s: CardSpec): string {
  const lines = [
    `我的 mytime 时间藏卡 ${fmtNo(s.no)} · ${s.role}`,
    `累计记录 ${fmtCardDuration(s.totalMs)}，共 ${s.count} 条、${s.days} 天`
  ]
  if (s.topActivity) lines.push(`最常做的事：${s.topActivity}`)
  return lines.join('\n')
}
