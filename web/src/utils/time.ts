export const MIN = 60_000
export const HOUR = 60 * MIN
/**
 * 固定 24 小时时长。**不要用它推算自然日边界** —— 夏令时切换日是 23h 或 25h。
 * 自然日运算一律走 addDays / startOfNextDay / startOfWeek / endOfMonth。
 */
export const DAY = 24 * HOUR

const pad = (n: number) => String(n).padStart(2, '0')

/** 本地零点 */
export function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** 按日历加减自然日，结果落在本地零点（夏令时日可能是 23h 或 25h）。 */
export function addDays(ts: number, n: number): number {
  const d = new Date(startOfDay(ts))
  d.setDate(d.getDate() + n)
  return d.getTime()
}

/** 次日本地零点（自然日边界，夏令时日可能是 23h 或 25h）。 */
export function startOfNextDay(ts: number): number {
  return addDays(ts, 1)
}

export function endOfDay(ts: number): number {
  return startOfNextDay(ts)
}

/** 服务端时钟与本机的最大可接受偏差；超过则判定服务端时钟不可信。 */
export const MAX_CLOCK_SKEW = 5 * MIN

/**
 * 由一次同步往返推算服务端时钟偏移。
 *
 * `offset = serverAt - (t0 + t1) / 2` —— 取往返中点，补偿单向网络延迟。
 * 直接用 `serverAt - Date.now()` 会少算半个 RTT，远程访问时偏差可达上百毫秒。
 *
 * 偏差超过 MAX_CLOCK_SKEW 时不信任服务端：offset 归零改用本机时钟
 * （否则 NAS 时钟错一天会让全部补记被 V4 拦死，或把未来时间当成过去），
 * skew 保留原始值供诊断与提示。
 */
export function calibrateOffset(
  serverAt: number,
  t0: number,
  t1: number
): { offset: number; skew: number; skewed: boolean } {
  const skew = Math.round(serverAt - (t0 + t1) / 2)
  const skewed = Math.abs(skew) > MAX_CLOCK_SKEW
  return { offset: skewed ? 0 : skew, skew, skewed }
}

/**
 * 按日历加减自然月，日期夹到目标月长度内。
 * 直接 setMonth 会溢出：1 月 31 日 + 1 月 = 3 月 3 日，月份导航会跳过 2 月。
 */
export function addMonths(ts: number, n: number): number {
  const d = new Date(startOfDay(ts))
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + n)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, lastDay))
  return d.getTime()
}

/** 归零到分钟，避免表单只显示到分钟而存储带秒/毫秒。 */
export function floorToMinute(ts: number): number {
  const d = new Date(ts)
  d.setSeconds(0, 0)
  return d.getTime()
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
  if (period === 'week') {
    const from = startOfWeek(ts)
    return [from, addDays(from, 7)]
  }
  return [startOfMonth(ts), endOfMonth(ts)]
}

/** 周期平移，结果恒为本地零点 —— 调用方不必再补 startOfDay。 */
export function shift(period: 'day' | 'week' | 'month', ts: number, dir: 1 | -1): number {
  if (period === 'day') return addDays(ts, dir)
  if (period === 'week') return addDays(ts, 7 * dir)
  return addMonths(ts, dir)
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
  if (t === shift('day', today, -1)) return '昨天'
  if (t === shift('day', today, 1)) return '明天'
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`
}

export function fmtRangeLabel(period: 'day' | 'week' | 'month', ts: number): string {
  const [from, to] = rangeOf(period, ts)
  if (period === 'day') return fmtDayLabel(ts)
  if (period === 'week') {
    // to 是下周一零点，末日本地零点要用日历减一天，不能 to - DAY（DST 周会差 1 小时）
    const end = addDays(to, -1)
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
  if (!Number.isFinite(ts)) return ''
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`
}

/**
 * 空值或非法输入返回 NaN，由调用方校验，禁止静默回退到当前时刻。
 * 正则必须锚定到结尾：否则 `2026-12-25T10:00:30` 会被接受，
 * 把秒带进分钟精度的领域模型里。
 */
export function fromLocalInput(v: string): number {
  if (!v || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return NaN
  const t = new Date(v).getTime()
  return Number.isFinite(t) ? t : NaN
}

export function toTimeInput(ts: number): string {
  return Number.isFinite(ts) ? fmtTime(ts) : ''
}

/** 把 "HH:mm" 应用到某一天上 */
export function applyTime(dayTs: number, hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  const d = new Date(startOfDay(dayTs))
  d.setHours(h || 0, m || 0, 0, 0)
  return d.getTime()
}

/**
 * 把 <input type="time"> 的 "HH:mm" 解析到锚点日（nextDay 表示次日）。
 * 与 fromLocalInput 同样要求完整格式，非法返回 NaN，禁止静默回退到当前时刻。
 */
export function fromTimeInput(dayTs: number, hhmm: string, nextDay = false): number {
  if (!/^\d{2}:\d{2}$/.test(hhmm || '')) return NaN
  const [h, m] = hhmm.split(':').map(Number)
  if (h > 23 || m > 59) return NaN
  return applyTime(nextDay ? startOfNextDay(dayTs) : startOfDay(dayTs), hhmm)
}

/** end 是否落在 start 所在自然日之后（跨日记录） */
export function isNextDay(start: number, end: number): boolean {
  return Number.isFinite(start) && Number.isFinite(end) && startOfDay(end) > startOfDay(start)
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
