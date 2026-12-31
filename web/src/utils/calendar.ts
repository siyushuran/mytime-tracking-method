import { startOfDay, startOfNextDay } from './time'

/** 日历网格的分钟刻度：拖拽/点击按 15 分钟吸附，记录本身保持分钟精度。 */
export const SNAP_MIN = 15
export const MIN_HOUR_HEIGHT = 36
export const MAX_HOUR_HEIGHT = 120
export const HOUR_HEIGHT_STEP = 12

export interface Timed {
  start: number
  end: number
}

export interface CalendarBlock<T extends Timed> {
  item: T
  /** 自当日 00:00 起的墙钟分钟，范围 [0, 1440] */
  start: number
  end: number
  lane: number
  /** 所属重叠簇的最大并发数，决定块宽度 */
  lanes: number
}

/** 把时间戳换算为当日墙钟分钟；次日零点归到 1440 而不是 0。 */
export function minuteOfDayIn(ts: number, dayTs: number): number {
  const day = startOfDay(dayTs)
  if (ts >= startOfNextDay(day)) return 1440
  if (ts <= day) return 0
  const d = new Date(ts)
  return d.getHours() * 60 + d.getMinutes()
}

/** 当日墙钟分钟还原为本地时间戳；1440 为次日本地零点。 */
export function minuteToTs(dayTs: number, minute: number): number {
  const m = Math.max(0, Math.min(1440, Math.round(minute)))
  if (m === 1440) return startOfNextDay(dayTs)
  const d = new Date(startOfDay(dayTs))
  d.setHours(Math.floor(m / 60), m % 60, 0, 0)
  return d.getTime()
}

/** 墙钟分钟 → 网格纵坐标（按墙钟算，跨夏令时日仍与刻度对齐）。 */
export function minuteToY(minute: number, hourHeight: number): number {
  return (minute / 60) * hourHeight
}

/** 网格纵坐标 → 吸附后的分钟刻度，夹在 [0, 1440]。 */
export function yToMinute(y: number, hourHeight: number, snap = SNAP_MIN): number {
  const maxY = 24 * hourHeight
  const clamped = Math.max(0, Math.min(maxY, y))
  return Math.min(1440, Math.round((clamped / hourHeight) * 60 / snap) * snap)
}

/**
 * 重叠区间分泳道：同一重叠簇内的记录并排显示，互不遮挡；
 * 簇之间复用第 0 泳道。输入需已按 start / end 排序（clipRecords 保证）。
 */
export function layoutDayBlocks<T extends Timed>(items: ReadonlyArray<T>): CalendarBlock<T>[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || a.end - b.end)
  const out: CalendarBlock<T>[] = []
  let cluster: Array<{ item: T; lane: number }> = []
  const laneEnds: number[] = []
  let clusterEnd = -Infinity

  const flush = () => {
    const lanes = Math.max(1, laneEnds.length)
    for (const entry of cluster) {
      out.push({ item: entry.item, start: entry.item.start, end: entry.item.end, lane: entry.lane, lanes })
    }
    cluster = []
    laneEnds.length = 0
    clusterEnd = -Infinity
  }

  for (const item of sorted) {
    if (cluster.length && item.start >= clusterEnd) flush()
    let lane = laneEnds.findIndex((end) => end <= item.start)
    if (lane < 0) {
      lane = laneEnds.length
      laneEnds.push(item.end)
    } else {
      laneEnds[lane] = item.end
    }
    cluster.push({ item, lane })
    if (item.end > clusterEnd) clusterEnd = item.end
  }
  if (cluster.length) flush()
  return out
}
