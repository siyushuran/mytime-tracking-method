import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

interface TimerState {
  activity: string
  categoryId: string
  tagIds: string[]
  startedAt: number // 本段开始计时的时刻
  accumulated: number // 已暂停累计的毫秒
  running: boolean
}

const KEY = 'mytime.timer'

export const useTimerStore = defineStore('timer', () => {
  const state = ref<TimerState | null>(load())
  const tick = ref(Date.now())
  let handle: number | null = null

  function load(): TimerState | null {
    try {
      const raw = localStorage.getItem(KEY)
      return raw ? (JSON.parse(raw) as TimerState) : null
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

  function start(activity: string, categoryId: string, tagIds: string[] = []) {
    state.value = { activity, categoryId, tagIds, startedAt: Date.now(), accumulated: 0, running: true }
    tick.value = Date.now()
    persist()
    ensureTick()
  }

  function pause() {
    const s = state.value
    if (!s || !s.running) return
    s.accumulated += Date.now() - s.startedAt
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

  /** 结束计时将生成的区间（不改变状态），供入库前校验。 */
  function peek(): { start: number; end: number } | null {
    const s = state.value
    if (!s) return null
    const end = Date.now()
    const total = s.accumulated + (s.running ? Math.max(0, end - s.startedAt) : 0)
    return { start: end - total, end }
  }

  /** 结束计时，返回起止时间（供生成记录）。 */
  function stop(): { start: number; end: number; activity: string; categoryId: string; tagIds: string[] } | null {
    const s = state.value
    if (!s) return null
    const range = peek()!
    const res = {
      start: range.start,
      end: range.end,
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

  return { state, active, elapsed, start, pause, resume, update, peek, stop, discard }
})
