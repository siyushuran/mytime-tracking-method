import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

export interface TimerSegment {
  start: number
  end: number
}

interface TimerState {
  activity: string
  categoryId: string
  tagIds: string[]
  startedAt: number // 当前运行段的起点（resume 会重置）
  originAt: number // 首次开始时刻，只写一次，用于展示
  /** 已完成的运行段。暂停期间的空档不计入任何一段。 */
  segments: TimerSegment[]
  accumulated: number // 已完成段的总时长
  running: boolean
}

const KEY = 'mytime.timer'

export const useTimerStore = defineStore('timer', () => {
  const state = ref<TimerState | null>(load())
  const tick = ref(Date.now())
  let handle: number | null = null

  /**
   * 载入并迁移旧结构。旧版本只有 startedAt + accumulated，
   * 无法还原暂停空档，只能把累计时长折成一段放在当前段之前 ——
   * 保住已计的时间（丢时间比可能重叠更糟），新版本起暂停不再压缩区间。
   */
  function load(): TimerState | null {
    try {
      const raw = localStorage.getItem(KEY)
      if (!raw) return null
      const s = JSON.parse(raw) as Partial<TimerState> & { accumulated?: number }
      if (!s || typeof s.startedAt !== 'number') return null
      const segments = Array.isArray(s.segments) ? s.segments : []
      const accumulated = typeof s.accumulated === 'number' ? s.accumulated : 0
      let originAt = typeof s.originAt === 'number' ? s.originAt : s.startedAt
      if (!Array.isArray(s.segments) && accumulated > 0) {
        segments.push({ start: s.startedAt - accumulated, end: s.startedAt })
        originAt = s.startedAt - accumulated
      }
      return {
        activity: s.activity ?? '',
        categoryId: s.categoryId ?? '',
        tagIds: Array.isArray(s.tagIds) ? s.tagIds : [],
        startedAt: s.startedAt,
        originAt,
        segments,
        accumulated,
        running: !!s.running
      }
    } catch {
      return null
    }
  }

  function persist() {
    if (state.value) localStorage.setItem(KEY, JSON.stringify(state.value))
    else localStorage.removeItem(KEY)
  }

  function ensureTick() {
    if (handle) return
    handle = window.setInterval(() => {
      tick.value = Date.now()
      if (!state.value?.running) stopTick()
    }, 1000)
  }

  function stopTick() {
    if (handle) window.clearInterval(handle)
    handle = null
  }

  const active = computed(() => !!state.value)

  const elapsed = computed(() => {
    const s = state.value
    if (!s) return 0
    return s.accumulated + (s.running ? Math.max(0, tick.value - s.startedAt) : 0)
  })

  /** 首次开始时刻：暂停/继续不会改它。 */
  const originAt = computed(() => state.value?.originAt ?? 0)

  function start(activity: string, categoryId: string, tagIds: string[] = []) {
    const t = Date.now()
    state.value = {
      activity,
      categoryId,
      tagIds,
      startedAt: t,
      originAt: t,
      segments: [],
      accumulated: 0,
      running: true
    }
    tick.value = t
    persist()
    ensureTick()
  }

  function pause() {
    const s = state.value
    if (!s || !s.running) return
    const end = Date.now()
    // 结束当前段并独立保存：暂停期间的空档不属于这次计时，
    // 压缩成连续区间会让停止入库时与期间补记的记录重叠而写不进去。
    s.segments.push({ start: s.startedAt, end })
    s.accumulated += Math.max(0, end - s.startedAt)
    s.running = false
    persist()
  }

  function resume() {
    const s = state.value
    if (!s || s.running) return
    s.startedAt = Date.now()
    s.running = true
    tick.value = Date.now()
    persist()
    ensureTick()
  }

  function update(patch: Partial<Pick<TimerState, 'activity' | 'categoryId' | 'tagIds'>>) {
    if (!state.value) return
    Object.assign(state.value, patch)
    persist()
  }

  /**
   * 结束计时将生成的区间（不改变状态），供入库前校验。
   *
   * ranges 是真实工作过的各段，**不含暂停空档**；start/end 保留首次起点与当前时刻，
   * 仅用于展示，判定与入库一律用 ranges。
   */
  function peek(): { start: number; end: number; ranges: TimerSegment[] } | null {
    const s = state.value
    if (!s) return null
    const end = Date.now()
    const ranges = s.segments.map((seg) => ({ ...seg }))
    if (s.running) ranges.push({ start: s.startedAt, end })
    const first = ranges.length ? ranges[0].start : s.originAt
    const last = ranges.length ? ranges[ranges.length - 1].end : end
    return { start: first, end: last, ranges }
  }

  /**
   * 进行中计时占用的区间：已完成段是有限区间，当前运行段右端点开放（会一直跑到停止）。
   */
  function reservedRanges(): Array<{ start: number; end: number; label: string }> {
    const s = state.value
    if (!s) return []
    const out = s.segments.map((seg) => ({ start: seg.start, end: seg.end, label: '进行中的计时' }))
    if (s.running) {
      out.push({ start: s.startedAt, end: Number.MAX_SAFE_INTEGER, label: '进行中的计时' })
    }
    return out
  }

  /** 结束计时，返回各段起止（供生成记录）。 */
  function stop(): {
    ranges: TimerSegment[]
    activity: string
    categoryId: string
    tagIds: string[]
  } | null {
    const s = state.value
    if (!s) return null
    const range = peek()!
    const res = {
      ranges: range.ranges,
      activity: s.activity,
      categoryId: s.categoryId,
      tagIds: s.tagIds
    }
    state.value = null
    persist()
    stopTick()
    return res
  }

  function discard() {
    state.value = null
    persist()
    stopTick()
  }

  if (state.value?.running) ensureTick()

  return { state, active, elapsed, originAt, start, pause, resume, update, peek, reservedRanges, stop, discard }
})
