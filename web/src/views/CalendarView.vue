<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import Icon from '../components/Icon.vue'
import RecordSheet from '../components/RecordSheet.vue'
import { useDataStore } from '../stores/data'
import { useTimerStore } from '../stores/timer'
import { useToastStore } from '../stores/toast'
import type { Entity, RecordData } from '../types'
import {
  HOUR_HEIGHT_STEP,
  MAX_HOUR_HEIGHT,
  MIN_HOUR_HEIGHT,
  SNAP_MIN,
  layoutDayBlocks,
  minuteOfDayIn,
  minuteToTs,
  minuteToY,
  yToMinute,
  type CalendarBlock
} from '../utils/calendar'
import { checkRange } from '../utils/record'
import { clipRecords, totalMs } from '../utils/stats'
import {
  addDays,
  fmtDayLabel,
  fmtRangeLabel,
  fmtShort,
  fmtTime,
  startOfDay,
  startOfNextDay,
  startOfWeek
} from '../utils/time'

type ViewMode = 'week' | 'day'
/** 布局用的当日切片：start/end 为墙钟分钟，clipStart/clipEnd 为裁剪后的真实时间戳。 */
interface DayItem {
  id: string
  activity: string
  categoryId: string
  clipStart: number
  clipEnd: number
  start: number
  end: number
}

interface DayColumn {
  ts: number
  dateLabel: string
  weekday: string
  isToday: boolean
  isWeekend: boolean
  isFuture: boolean
  total: number
  count: number
  blocks: CalendarBlock<DayItem>[]
  invalid: Entity<RecordData>[]
  timer: { startMin: number; endMin: number; label: string; lane: number; lanes: number } | null
}

interface DragState {
  dayTs: number
  anchor: number
  from: number
  to: number
  moved: boolean
}

const data = useDataStore()
const timer = useTimerStore()
const toast = useToastStore()

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const TIMER_ID = '__running_timer__'
const view = ref<ViewMode>('week')
const cursor = ref(startOfDay(Date.now()))
const hourHeight = ref(56)
const filterCat = ref<string | null>(null)
const tick = ref(Date.now())
const scrollRef = ref<HTMLElement | null>(null)

let timerId: number | null = null

const currentTs = computed(() => tick.value + data.serverOffset)
const todayTs = computed(() => startOfDay(currentTs.value))
const gridHeight = computed(() => 24 * hourHeight.value)
const nowMinute = computed(() => minuteOfDayIn(currentTs.value, todayTs.value))
const nowY = computed(() => minuteToY(nowMinute.value, hourHeight.value))

const rangeLabel = computed(() =>
  view.value === 'week' ? fmtRangeLabel('week', cursor.value) : fmtDayLabel(cursor.value)
)

const days = computed(() => {
  const start = view.value === 'week' ? startOfWeek(cursor.value) : startOfDay(cursor.value)
  const count = view.value === 'week' ? 7 : 1
  return Array.from({ length: count }, (_, i) => addDays(start, i))
})

const timerRange = computed(() => {
  if (!timer.state?.running) return null
  const peeked = timer.peek()
  // 只画当前运行的那一段：暂停期间的空档不属于计时，画出来会盖住期间补记的记录。
  const cur = peeked?.ranges[peeked.ranges.length - 1]
  return cur ? { start: cur.start, end: cur.end } : null
})

const columnOf = (dayTs: number): DayColumn => {
  const dayEnd = startOfNextDay(dayTs)
  const clips = clipRecords(data.records, dayTs, dayEnd).filter(
    (c) => !filterCat.value || c.categoryId === filterCat.value
  )
  const items: DayItem[] = clips.map((c) => ({
    id: c.id,
    activity: c.activity,
    categoryId: c.categoryId,
    clipStart: c.start,
    clipEnd: c.end,
    start: minuteOfDayIn(c.start, dayTs),
    end: minuteOfDayIn(c.end, dayTs)
  }))
  const d = new Date(dayTs)
  const running = timerRange.value
  let timerBlock: DayColumn['timer'] = null
  if (running && running.start < dayEnd && running.end > dayTs) {
    timerBlock = {
      startMin: minuteOfDayIn(Math.max(running.start, dayTs), dayTs),
      endMin: minuteOfDayIn(Math.min(running.end, dayEnd), dayTs),
      label: `计时中 · ${fmtTime(Math.max(running.start, dayTs))}`,
      lane: 0,
      lanes: 1
    }
  }
  // 计时器与记录一起分泳道，避免全宽占位盖住已记录块
  const layoutItems: DayItem[] = [...items]
  if (timerBlock) {
    layoutItems.push({
      id: TIMER_ID,
      activity: timerBlock.label,
      categoryId: '',
      clipStart: Math.max(running!.start, dayTs),
      clipEnd: Math.min(running!.end, dayEnd),
      start: timerBlock.startMin,
      end: timerBlock.endMin
    })
  }
  const laid = layoutDayBlocks(layoutItems)
  const timerLaid = laid.find((b) => b.item.id === TIMER_ID)
  return {
    ts: dayTs,
    dateLabel: `${d.getMonth() + 1}月${d.getDate()}日`,
    weekday: WEEKDAYS[d.getDay()],
    isToday: dayTs === todayTs.value,
    isWeekend: d.getDay() === 0 || d.getDay() === 6,
    isFuture: dayTs > todayTs.value,
    total: totalMs(clips),
    count: clips.length,
    blocks: laid.filter((b) => b.item.id !== TIMER_ID),
    invalid:
      filterCat.value || !data.invalidRecords.length
        ? []
        : data.invalidRecords.filter((r) => {
            const s = r.data?.start
            return (Number.isFinite(s) ? s : dayTs) >= dayTs && (Number.isFinite(s) ? s : dayTs) < dayEnd
          }),
    timer: timerBlock && timerLaid
      ? { ...timerBlock, lane: timerLaid.lane, lanes: timerLaid.lanes }
      : null
  }
}

const columns = computed(() => days.value.map(columnOf))
const weekTotal = computed(() => columns.value.reduce((a, c) => a + c.total, 0))

// ---------- 拖拽 / 点击补记 ----------

const drag = ref<DragState | null>(null)

function minuteFromPointer(e: PointerEvent, el: HTMLElement): number {
  const rect = el.getBoundingClientRect()
  return yToMinute(e.clientY - rect.top, hourHeight.value)
}

function onColumnDown(e: PointerEvent, dayTs: number) {
  if (e.button !== 0) return
  if (timer.active) {
    toast.show('计时器正在运行，请先停止后再补记')
    return
  }
  const el = e.currentTarget as HTMLElement
  try {
    el.setPointerCapture(e.pointerId)
  } catch {
    // 某些环境不支持捕获时仍按普通点击处理
  }
  const minute = minuteFromPointer(e, el)
  drag.value = { dayTs, anchor: minute, from: minute, to: minute, moved: false }
  e.preventDefault()
}

function onColumnMove(e: PointerEvent, dayTs: number) {
  const d = drag.value
  if (!d || d.dayTs !== dayTs) return
  const minute = minuteFromPointer(e, e.currentTarget as HTMLElement)
  d.from = Math.min(d.anchor, minute)
  d.to = Math.max(d.anchor, minute)
  d.moved = d.to - d.from >= SNAP_MIN
}

function onColumnUp(e: PointerEvent, dayTs: number) {
  const d = drag.value
  if (!d || d.dayTs !== dayTs) return
  drag.value = null
  const el = e.currentTarget as HTMLElement
  try {
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
  } catch {
    // 忽略
  }

  let from = d.from
  let to = d.to
  if (!d.moved) {
    // 单击：默认 30 分钟，右边界不超过当前时刻（历史日可满到 24:00）
    from = Math.min(d.anchor, 1440 - SNAP_MIN)
    to = Math.min(1440, from + 30)
    if (dayTs === todayTs.value) {
      const limit = Math.floor(nowMinute.value / SNAP_MIN) * SNAP_MIN
      if (from > limit) {
        toast.show('不能记录未来的时间')
        return
      }
      to = Math.min(to, limit)
      if (to - from < SNAP_MIN) from = Math.max(0, to - SNAP_MIN)
    }
  }
  if (to - from < SNAP_MIN) {
    toast.show('不能记录未来的时间')
    return
  }
  const start = minuteToTs(dayTs, from)
  const end = minuteToTs(dayTs, to)
  if (start >= currentTs.value || end > currentTs.value) {
    toast.show('不能记录未来的时间')
    return
  }
  const issue = checkRange(start, end, { now: currentTs.value, records: data.records })
  if (issue) {
    // 重叠时仍打开表单，让冲突修正候选可用；其余原因直接提示
    if (issue.code !== 'overlap') return toast.show(issue.message)
  }
  openAdd(dayTs, start, end)
}

function onColumnCancel() {
  drag.value = null
}

// ---------- 记录表单 ----------

const sheet = ref(false)
const editId = ref<string | undefined>(undefined)
const nextId = ref<string | undefined>(undefined)
const draft = ref<Partial<RecordData> | undefined>(undefined)
const hint = ref('')
const sheetDayTs = ref(startOfDay(Date.now()))

function openAdd(dayTs: number, start: number, end: number) {
  draft.value = {
    start,
    end,
    categoryId: filterCat.value ?? data.categories[0]?.id ?? ''
  }
  hint.value = `已按日历选区 ${fmtTime(start)}–${fmtTime(end)}`
  editId.value = undefined
  nextId.value = undefined
  sheetDayTs.value = dayTs
  sheet.value = true
}

function openEdit(clip: { id: string }, dayTs: number) {
  const idx = data.records.findIndex((r) => r.id === clip.id)
  editId.value = clip.id
  nextId.value = idx >= 0 ? data.records[idx + 1]?.id : undefined
  draft.value = undefined
  hint.value = ''
  sheetDayTs.value = dayTs
  sheet.value = true
}

function openInvalid(id: string, dayTs: number) {
  editId.value = id
  nextId.value = undefined
  draft.value = undefined
  hint.value = ''
  sheetDayTs.value = dayTs
  sheet.value = true
}

// ---------- 导航与显示 ----------

function go(dir: 1 | -1) {
  cursor.value = startOfDay(addDays(cursor.value, (view.value === 'week' ? 7 : 1) * dir))
}

function goToday() {
  cursor.value = todayTs.value
}

function zoom(dir: 1 | -1) {
  hourHeight.value = Math.max(
    MIN_HOUR_HEIGHT,
    Math.min(MAX_HOUR_HEIGHT, hourHeight.value + dir * HOUR_HEIGHT_STEP)
  )
}

function scrollToNow() {
  const el = scrollRef.value
  if (!el) return
  el.scrollTo({ top: Math.max(0, nowY.value - 120), behavior: 'smooth' })
}

function catName(id: string) {
  return data.categoryMap[id]?.data.name || '未分类'
}

function catColor(id: string) {
  return data.categoryMap[id]?.data.color || 'var(--sub)'
}

function blockHeight(b: { start: number; end: number }) {
  return minuteToY(b.end, hourHeight.value) - minuteToY(b.start, hourHeight.value)
}

/** 相邻块上下各留 1px，避免首尾相接时边框与内容视觉粘连。 */
function blockStyle(b: CalendarBlock<DayItem>) {
  const top = minuteToY(b.start, hourHeight.value)
  const raw = blockHeight(b)
  const inset = raw > 8 ? 1 : 0
  return {
    top: `${top + inset}px`,
    height: `${Math.max(5, raw - inset * 2)}px`,
    left: `calc(${(b.lane * 100) / b.lanes}% + 2px)`,
    width: `calc(${100 / b.lanes}% - 4px)`
  }
}

/** 按实际像素高度决定展示几行，避免文字被 overflow:hidden 裁成半行。 */
function blockDensity(b: CalendarBlock<DayItem>): 'micro' | 'compact' | 'medium' | 'full' {
  const h = blockHeight(b)
  if (h < 24) return 'micro'
  if (h < 38) return 'compact'
  if (h < 56) return 'medium'
  return 'full'
}

function previewStyle(d: DragState) {
  const top = minuteToY(d.from, hourHeight.value)
  return {
    top: `${top}px`,
    height: `${Math.max(6, minuteToY(d.to, hourHeight.value) - top)}px`
  }
}

function timerStyle(t: NonNullable<DayColumn['timer']>) {
  const top = minuteToY(t.startMin, hourHeight.value)
  const raw = minuteToY(t.endMin, hourHeight.value) - top
  const inset = raw > 8 ? 1 : 0
  return {
    top: `${top + inset}px`,
    height: `${Math.max(6, raw - inset * 2)}px`,
    left: `calc(${(t.lane * 100) / t.lanes}% + 2px)`,
    width: `calc(${100 / t.lanes}% - 4px)`
  }
}

function hourLabel(h: number) {
  return `${String(h).padStart(2, '0')}:00`
}

onMounted(() => {
  timerId = window.setInterval(() => {
    tick.value = Date.now()
  }, 30_000)
})
onUnmounted(() => {
  if (timerId) window.clearInterval(timerId)
})
</script>

<template>
  <div class="max-w-[1400px] mx-auto px-3 md:px-5 pt-4 pb-safe space-y-3">
    <!-- 顶部工具条 -->
    <header class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <h1 class="text-base font-medium">日历</h1>
        <div class="seg">
          <button :class="{ on: view === 'week' }" @click="view = 'week'">周</button>
          <button :class="{ on: view === 'day' }" @click="view = 'day'">天</button>
        </div>
        <div class="flex items-center gap-0.5">
          <button class="p-1.5 t-sub rounded-lg" aria-label="上一页" @click="go(-1)">
            <Icon name="left" :size="18" />
          </button>
          <button class="px-2 text-sm font-medium whitespace-nowrap" @click="goToday">
            {{ rangeLabel }}
          </button>
          <button class="p-1.5 t-sub rounded-lg" aria-label="下一页" @click="go(1)">
            <Icon name="right" :size="18" />
          </button>
          <button class="btn btn-soft btn-sm ml-1" @click="goToday">今天</button>
        </div>
      </div>
      <div class="flex items-center gap-2 text-xs t-sub">
        <span>已记录 <strong class="text-sm font-medium" style="color: var(--text)">{{ fmtShort(weekTotal) }}</strong></span>
        <button class="btn btn-ghost btn-sm" @click="scrollToNow">现在</button>
      </div>
    </header>

    <!-- 分类筛选 -->
    <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
      <button
        class="chip shrink-0 text-xs"
        :style="filterCat === null ? 'background: var(--accent); color: var(--accent-text)' : ''"
        @click="filterCat = null"
      >
        全部分类
      </button>
      <button
        v-for="c in data.categories"
        :key="c.id"
        class="chip shrink-0 text-xs"
        :style="filterCat === c.id ? `background: ${c.data.color}; color: #fff` : ''"
        @click="filterCat = filterCat === c.id ? null : c.id"
      >
        <span class="w-2 h-2 rounded-full" :style="{ background: filterCat === c.id ? '#fff' : c.data.color }" />
        {{ c.data.name }}
      </button>
    </div>

    <!-- 日历网格 -->
    <div ref="scrollRef" class="cal-scroll card overflow-auto">
      <div class="cal-inner" :style="{ minWidth: view === 'week' ? '840px' : '100%' }">
        <!-- 表头 -->
        <div class="cal-head sticky top-0 z-20 flex" style="background: var(--bg-elev)">
          <div
            class="cal-axis-head sticky left-0 z-30 flex items-center justify-center gap-1"
            style="background: var(--bg-elev)"
          >
            <button class="cal-zoom" aria-label="缩小时间刻度" :disabled="hourHeight <= MIN_HOUR_HEIGHT" @click="zoom(-1)">
              <Icon name="minus" :size="14" />
            </button>
            <button class="cal-zoom" aria-label="放大时间刻度" :disabled="hourHeight >= MAX_HOUR_HEIGHT" @click="zoom(1)">
              <Icon name="plus" :size="14" />
            </button>
          </div>
          <div
            v-for="col in columns"
            :key="col.ts"
            class="cal-day-head flex-1 min-w-0"
            :class="{ 'is-today': col.isToday, 'is-weekend': col.isWeekend }"
          >
            <div class="flex items-baseline gap-1.5 truncate">
              <span class="text-xs font-medium truncate" :style="col.isToday ? 'color: var(--accent)' : ''">
                {{ col.dateLabel }}
              </span>
              <span class="text-[11px] t-sub">{{ col.weekday }}</span>
              <span
                v-if="col.isToday"
                class="text-[10px] px-1.5 py-0.5 rounded-full shrink-0"
                style="background: var(--accent); color: var(--accent-text)"
              >今天</span>
            </div>
            <div class="flex items-center gap-1.5 text-[11px] t-sub mt-0.5 tabular-nums">
              <span>{{ col.total ? fmtShort(col.total) : '—' }}</span>
              <span v-if="col.count">{{ col.count }} 条</span>
              <button
                v-if="col.invalid.length"
                class="text-[10px] px-1 rounded"
                style="color: var(--danger); background: var(--danger-soft)"
                @click="openInvalid(col.invalid[0].id, col.ts)"
              >
                时间异常
              </button>
            </div>
          </div>
        </div>

        <!-- 时间轴 + 日列 -->
        <div class="cal-body flex" :style="{ height: `${gridHeight}px` }">
          <div class="cal-axis sticky left-0 z-10" :style="{ height: `${gridHeight}px` }">
            <div
              v-for="h in 23"
              :key="h"
              class="cal-hour-label tabular-nums"
              :style="{ top: `${h * hourHeight}px` }"
            >
              {{ hourLabel(h) }}
            </div>
          </div>

          <div
            v-for="col in columns"
            :key="col.ts"
            class="cal-col flex-1 min-w-0"
            :class="{ 'is-today': col.isToday, 'is-weekend': col.isWeekend, 'is-future': col.isFuture }"
            :style="{ height: `${gridHeight}px` }"
            @pointerdown="onColumnDown($event, col.ts)"
            @pointermove="onColumnMove($event, col.ts)"
            @pointerup="onColumnUp($event, col.ts)"
            @pointercancel="onColumnCancel"
          >
            <!-- 整点与半点刻度 -->
            <div class="cal-lines" aria-hidden="true">
              <div v-for="h in 24" :key="h" class="cal-hour-cell" :style="{ height: `${hourHeight}px` }" />
            </div>

            <!-- 记录块 -->
            <div class="cal-blocks">
              <button
                v-for="b in col.blocks"
                :key="b.item.id"
                class="cal-block"
                :class="`is-${blockDensity(b)}`"
                :style="{
                  ...blockStyle(b),
                  background: `color-mix(in srgb, ${catColor(b.item.categoryId)} 16%, transparent)`,
                  borderLeftColor: catColor(b.item.categoryId)
                }"
                :title="`${catName(b.item.categoryId)}${b.item.activity ? ' · ' + b.item.activity : ''} | ${fmtTime(b.item.clipStart)}–${fmtTime(b.item.clipEnd)} (${fmtShort(b.item.clipEnd - b.item.clipStart)})`"
                @pointerdown.stop
                @click.stop="openEdit(b.item, col.ts)"
              >
                <template v-if="blockDensity(b) === 'micro'">
                  <span class="truncate">{{ b.item.activity || catName(b.item.categoryId) }}</span>
                </template>
                <template v-else-if="blockDensity(b) === 'compact'">
                  <span class="truncate">{{ b.item.activity || catName(b.item.categoryId) }}</span>
                  <span class="tabular-nums shrink-0 opacity-80">{{ fmtTime(b.item.clipStart) }}</span>
                </template>
                <template v-else-if="blockDensity(b) === 'medium'">
                  <div class="text-xs font-medium truncate">
                    {{ b.item.activity || catName(b.item.categoryId) }}
                  </div>
                  <div class="text-[11px] t-sub truncate">
                    {{ fmtTime(b.item.clipStart) }}–{{ fmtTime(b.item.clipEnd) }}
                  </div>
                </template>
                <template v-else>
                  <div class="text-xs font-medium truncate">
                    {{ b.item.activity || catName(b.item.categoryId) }}
                  </div>
                  <div class="text-[11px] t-sub truncate mt-0.5">
                    {{ b.item.activity ? catName(b.item.categoryId) + ' · ' : '' }}{{ fmtTime(b.item.clipStart) }}–{{ fmtTime(b.item.clipEnd) }}
                  </div>
                  <div class="text-[11px] tabular-nums mt-0.5" :style="{ color: catColor(b.item.categoryId) }">
                    {{ fmtShort(b.item.clipEnd - b.item.clipStart) }}
                  </div>
                </template>
              </button>

              <!-- 进行中的计时器占位 -->
              <div
                v-if="col.timer"
                class="cal-timer"
                :style="timerStyle(col.timer)"
                @pointerdown.stop
              >
                {{ col.timer.label }}
              </div>
            </div>

            <!-- 拖拽预览 -->
            <div
              v-if="drag && drag.dayTs === col.ts"
              class="cal-preview"
              :class="{ active: drag.moved }"
              :style="previewStyle(drag)"
            >
              <span v-if="drag.moved" class="cal-preview-label tabular-nums">
                {{ fmtTime(minuteToTs(col.ts, drag.from)) }}–{{ fmtTime(minuteToTs(col.ts, drag.to)) }}
              </span>
            </div>

            <!-- 当前时间线 -->
            <div v-if="col.isToday" class="cal-now" :style="{ top: `${nowY}px` }">
              <span class="cal-now-label tabular-nums">{{ fmtTime(currentTs) }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <p class="text-xs t-sub px-1">点击空白网格或按住拖动，可补记对应时段；点记录块可编辑。</p>

    <RecordSheet
      :open="sheet"
      :record-id="editId"
      :draft="draft"
      :hint="hint"
      :next-record-id="nextId"
      :day-ts="sheetDayTs"
      @close="sheet = false"
    />
  </div>
</template>

<style scoped>
.cal-scroll {
  height: calc(100vh - 232px);
  min-height: 420px;
  touch-action: pan-x pan-y;
}
.cal-inner {
  width: 100%;
}
.cal-head {
  border-bottom: 1px solid var(--sep);
}
.cal-axis-head {
  width: 52px;
  min-width: 52px;
  height: 62px;
  border-right: 1px solid var(--sep);
}
.cal-zoom {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: var(--fill);
  color: var(--text);
}
.cal-zoom:disabled {
  opacity: 0.35;
}
.cal-day-head {
  padding: 10px 8px 8px;
  border-right: 1px solid var(--sep);
  background: var(--bg-elev);
}
.cal-day-head.is-today {
  background: var(--accent-soft);
}
.cal-day-head.is-weekend:not(.is-today) {
  background: var(--fill);
}
.cal-axis {
  position: sticky;
  left: 0;
  width: 52px;
  min-width: 52px;
  background: var(--bg-elev);
  border-right: 1px solid var(--sep);
}
.cal-hour-label {
  position: absolute;
  right: 6px;
  transform: translateY(-50%);
  font-size: 11px;
  color: var(--sub);
  line-height: 1;
}
.cal-col {
  position: relative;
  cursor: crosshair;
  border-right: 1px solid var(--sep);
  user-select: none;
  -webkit-user-select: none;
}
.cal-col.is-today {
  background: var(--accent-soft);
}
.cal-col.is-weekend:not(.is-today) {
  background: color-mix(in srgb, var(--fill) 55%, transparent);
}
.cal-col.is-future {
  cursor: not-allowed;
}
.cal-lines,
.cal-blocks {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.cal-hour-cell {
  border-top: 1px solid var(--sep);
  position: relative;
}
.cal-hour-cell::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  border-top: 1px dashed var(--sep);
}
.cal-block {
  position: absolute;
  pointer-events: auto;
  overflow: hidden;
  text-align: left;
  padding: 3px 5px 3px 6px;
  border-left: 3px solid var(--sub);
  border-radius: 5px;
  line-height: 1.25;
  font-size: 12px;
  color: var(--text);
  transition: filter 0.12s ease;
}
.cal-block:hover {
  filter: brightness(0.96);
}
.cal-block .t-sub {
  opacity: 0.85;
}
.cal-block.is-micro {
  padding: 0 4px;
  border-left-width: 2px;
  font-size: 10px;
  line-height: 1.1;
}
.cal-block.is-compact .tabular-nums {
  margin-left: 4px;
}
.cal-block.is-medium {
  line-height: 1.2;
}
.cal-block.is-medium .t-sub {
  margin-top: 1px;
}
.cal-timer {
  position: absolute;
  left: 2px;
  right: 2px;
  padding: 3px 6px;
  border-radius: 5px;
  border: 1px dashed var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  overflow: hidden;
  white-space: nowrap;
}
.cal-preview {
  position: absolute;
  left: 2px;
  right: 2px;
  border: 1px dashed var(--accent);
  border-radius: 5px;
  background: var(--accent-soft);
  pointer-events: none;
}
.cal-preview.active {
  border-style: solid;
}
.cal-preview-label {
  position: absolute;
  left: 4px;
  top: 2px;
  font-size: 10px;
  color: var(--accent);
}
.cal-now {
  position: absolute;
  left: 0;
  right: 0;
  height: 0;
  border-top: 2px solid var(--danger);
  pointer-events: none;
}
.cal-now::before {
  content: "";
  position: absolute;
  left: -4px;
  top: -5px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger);
}
.cal-now-label {
  position: absolute;
  right: 3px;
  top: -9px;
  padding: 1px 4px;
  border-radius: 4px;
  font-size: 10px;
  line-height: 1.2;
  background: var(--danger);
  color: #fff;
}

@media (max-width: 767px) {
  .cal-scroll {
    height: calc(100vh - 270px);
    min-height: 360px;
  }
}
</style>
