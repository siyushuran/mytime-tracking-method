export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR

const pad = (n: number) => String(n).padStart(2, '0')

/** 本地零点 */
export function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function endOfDay(ts: number): number {
  return startOfDay(ts) + DAY
}

/** 周一为一周起点 */
export function startOfWeek(ts: number): number {
  const d = new Date(startOfDay(ts))
  const day = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - day)
  return d.getTime()
}

export function startOfMonth(ts: number): number {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}

export function endOfMonth(ts: number): number {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()
}

export function rangeOf(period: 'day' | 'week' | 'month', ts: number): [number, number] {
  if (period === 'day') return [startOfDay(ts), endOfDay(ts)]
  if (period === 'week') return [startOfWeek(ts), startOfWeek(ts) + 7 * DAY]
  return [startOfMonth(ts), endOfMonth(ts)]
}

export function shift(period: 'day' | 'week' | 'month', ts: number, dir: 1 | -1): number {
  const d = new Date(ts)
  if (period === 'day') d.setDate(d.getDate() + dir)
  else if (period === 'week') d.setDate(d.getDate() + 7 * dir)
  else d.setMonth(d.getMonth() + dir)
  return d.getTime()
}

export function isSameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b)
}

export function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** yyyy-MM-dd */
export function fmtDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function fmtDateTime(ts: number): string {
  return `${fmtDate(ts)} ${fmtTime(ts)}`
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function fmtDayLabel(ts: number): string {
  const d = new Date(ts)
  const today = startOfDay(Date.now())
  const t = startOfDay(ts)
  if (t === today) return '今天'
  if (t === today - DAY) return '昨天'
  if (t === today + DAY) return '明天'
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`
}

export function fmtRangeLabel(period: 'day' | 'week' | 'month', ts: number): string {
  const [from, to] = rangeOf(period, ts)
  if (period === 'day') return fmtDayLabel(ts)
  if (period === 'week') {
    const end = to - DAY
    return `${new Date(from).getMonth() + 1}月${new Date(from).getDate()}日 – ${
      new Date(end).getMonth() + 1
    }月${new Date(end).getDate()}日`
  }
  const d = new Date(ts)
  return `${d.getFullYear()}年${d.getMonth() + 1}月`
}

/** 时长文案：1小时25分 */
export function fmtDuration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / MIN))
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h === 0) return `${m}分钟`
  if (m === 0) return `${h}小时`
  return `${h}小时${m}分`
}

/** 简短时长：1h25m */
export function fmtShort(ms: number): string {
  const mins = Math.max(0, Math.round(ms / MIN))
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h === 0) return `${m}m`
  return m === 0 ? `${h}h` : `${h}h${m}m`
}

/** <input type="datetime-local"> 用的本地值 */
export function toLocalInput(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`
}

export function fromLocalInput(v: string): number {
  const t = new Date(v).getTime()
  return Number.isNaN(t) ? Date.now() : t
}

export function toTimeInput(ts: number): string {
  return fmtTime(ts)
}

/** 把 "HH:mm" 应用到某一天上 */
export function applyTime(dayTs: number, hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  const d = new Date(startOfDay(dayTs))
  d.setHours(h || 0, m || 0, 0, 0)
  return d.getTime()
}

export function uid(): string {
  return (
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(2, 6)
  )
}

export const PRESET_COLORS = [
  '#0a84ff',
  '#30b0c7',
  '#34c759',
  '#ffd60a',
  '#ff9f0a',
  '#ff375f',
  '#bf5af2',
  '#5e5ce6',
  '#8e8e93'
]
