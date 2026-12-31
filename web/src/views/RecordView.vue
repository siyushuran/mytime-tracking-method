<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '../components/Icon.vue'
import TimerCard from '../components/TimerCard.vue'
import RecordSheet from '../components/RecordSheet.vue'
import { useDataStore } from '../stores/data'
import { useTimerStore } from '../stores/timer'
import { useToastStore } from '../stores/toast'
import type { RecordData, Shortcut } from '../types'
import { backfillHint, computeBackfillRange, type BackfillResult } from '../utils/backfill'
import { overlappedIds } from '../utils/record'
import { clipRecords, dayCoverageEnd, gapsOf, totalMs, unrecordedMs } from '../utils/stats'
import {
  MIN,
  endOfDay,
  fmtDate,
  fmtDayLabel,
  fmtDuration,
  fmtShort,
  fmtTime,
  shift,
  startOfDay
} from '../utils/time'

const data = useDataStore()
const timer = useTimerStore()
const toast = useToastStore()
const route = useRoute()

const now = () => Date.now() + data.serverOffset

/** 解析 ?day=YYYY-MM-DD（本地自然日），非法返回 null。 */
function parseDayQuery(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
  return dt.getTime()
}

const cursor = ref(parseDayQuery(route.query.day) ?? startOfDay(Date.now()))
watch(
  () => route.query.day,
  (q) => {
    const d = parseDayQuery(q)
    if (d !== null) cursor.value = d
  }
)

const dayStart = computed(() => startOfDay(cursor.value))
const dayEnd = computed(() => endOfDay(cursor.value))

const clips = computed(() => clipRecords(data.records, dayStart.value, dayEnd.value))
/** 异常记录的归属时刻：start → end → updatedAt，全部不可用时返回 undefined（不显示）。 */
function anchorOf(r: { data?: any; updatedAt?: number }): number | undefined {
  return [r.data?.start, r.data?.end, r.updatedAt].find(
    (v) => typeof v === 'number' && Number.isFinite(v)
  ) as number | undefined
}
/**
 * 时间异常记录归入**确定**的一天：优先用 start，其次 end，最后用 updatedAt。
 * 旧实现对 start 缺失的记录直接 `return true`，结果它会在每一天的时间线上重复出现。
 */
const invalid = computed(() =>
  data.invalidRecords.filter((r) => {
    const anchor = anchorOf(r)
    return anchor !== undefined && anchor < dayEnd.value && anchor >= dayStart.value
  })
)
const coverageEnd = computed(() => dayCoverageEnd(dayStart.value, dayEnd.value, now()))
const gaps = computed(() => gapsOf(clips.value, dayStart.value, coverageEnd.value))
const recorded = computed(() => totalMs(clips.value))
/** 统计口径的未记录时长（与 recorded 同源），展示用的空白条仍走 gaps（< 5 分钟不画）。 */
const unrecorded = computed(() => unrecordedMs(clips.value, dayStart.value, coverageEnd.value))
/**
 * 跨设备并发补记会在同步后产生本地 V6 拦不住的重叠。
 * 「不重叠」是软偏好：允许它存在，但必须让它可见，并给出可执行的修复入口。
 */
const overlapped = computed(() => overlappedIds(data.records))

/** 时间线：记录、空白与异常记录按时间顺序交织。 */
const timeline = computed(() => {
  const items: Array<
    | { type: 'rec'; start: number; c: (typeof clips.value)[number] }
    | { type: 'gap'; start: number; g: (typeof gaps.value)[number] }
    | { type: 'invalid'; start: number; id: string }
  > = []
  for (const c of clips.value) items.push({ type: 'rec', start: c.start, c })
  for (const g of gaps.value) items.push({ type: 'gap', start: g.start, g })
  for (const r of invalid.value) {
    items.push({ type: 'invalid', start: anchorOf(r) ?? dayStart.value, id: r.id })
  }
  return items.sort((a, b) => a.start - b.start)
})

const sheet = ref(false)
const editId = ref<string | undefined>(undefined)
const draft = ref<Partial<RecordData> | undefined>(undefined)
const hint = ref('')
const nextId = ref<string | undefined>(undefined)

function timerGuard(): boolean {
  if (timer.active) {
    toast.show('计时器正在运行，请先停止后再补记')
    return false
  }
  return true
}

/**
 * 阻断时若有可执行动作就直接提供动作。
 * 「请调整已有记录」这种话不可执行 —— 提示必须能落到一个按钮上。
 */
function reportBlock(res: Extract<BackfillResult, { ok: false }>) {
  if (res.action === 'edit-last') {
    const last = clips.value[clips.value.length - 1]
    if (last && confirm(`${res.error}。\n\n要现在调整最后一条记录吗？`)) {
      openEdit(last.id)
      return
    }
  }
  toast.show(res.error)
}

function openAdd(base?: Partial<RecordData>, customHint?: string) {
  if (!timerGuard()) return
  const res = computeBackfillRange(data.records, dayStart.value, now(), base)
  if (!res.ok) return reportBlock(res)
  draft.value = { ...base, start: res.range.start, end: res.range.end }
  // 空白段自带起止，承接说明不再适用；截断信息仍要保留
  hint.value = customHint
    ? [customHint, backfillHint({ ...res.range, source: 'explicit' })].filter(Boolean).join('；')
    : backfillHint(res.range)
  editId.value = undefined
  nextId.value = undefined
  sheet.value = true
}

function openEdit(id: string) {
  const idx = clips.value.findIndex((c) => c.id === id)
  const next = idx >= 0 ? clips.value[idx + 1] : undefined
  editId.value = id
  nextId.value = next?.id
  draft.value = undefined
  hint.value = ''
  sheet.value = true
}

function openGap(g: { start: number; end: number }) {
  openAdd({ start: g.start, end: g.end }, '已按空白段起止补记')
}

/** 快捷按钮：模板带默认时长时只记该时长；否则沿用顺延补满，空白过大时先预填表单确认。 */
async function useShortcut(s: Shortcut) {
  if (!timerGuard()) return
  const res = computeBackfillRange(data.records, dayStart.value, now())
  if (!res.ok) return reportBlock(res)
  const base = {
    activity: s.activity,
    categoryId: s.categoryId,
    tagIds: [...(s.tagIds ?? [])],
    note: s.note ?? ''
  }
  const tplMin = s.minutes && s.minutes > 0 ? s.minutes : 0
  let { start, end } = res.range
  if (tplMin > 0) {
    end = Math.min(end, start + tplMin * MIN)
  } else if (end - start > 2 * 60 * MIN) {
    openAdd(base)
    toast.show('空白超过 2 小时，请确认起止时间')
    return
  }
  if (end - start < MIN) {
    toast.show('当前时刻已与时间线尾端重合，请填写结束时间或调整已有记录')
    return
  }
  await data.save('record', { ...base, start, end })
  toast.show(`已记录 ${fmtTime(start)}–${fmtTime(end)}，点条目可调整`)
}

function catOf(id: string) {
  return data.categoryMap[id]
}

function tagNames(ids: string[]) {
  return ids.map((id) => data.tagMap[id]?.data.name).filter(Boolean)
}

function go(dir: 1 | -1) {
  cursor.value = startOfDay(shift('day', cursor.value, dir))
}

function goToday() {
  cursor.value = startOfDay(Date.now())
}

// ---------- 每日一句复盘 ----------
const reviewSaved = computed(() => data.reviewOf(dayStart.value)?.data.text ?? '')
const reviewDraft = ref(reviewSaved.value)
watch(
  [dayStart, reviewSaved],
  ([, saved]) => {
    reviewDraft.value = saved
  },
  { immediate: true }
)
const reviewDirty = computed(() => reviewDraft.value.trim() !== reviewSaved.value.trim())

async function saveReview() {
  if (!reviewDirty.value) return
  const text = reviewDraft.value.trim()
  const day = startOfDay(dayStart.value)
  const id = data.reviewIdFor(day)
  if (!text) {
    const prev = data.reviewOf(day)
    await data.remove('note', id)
    reviewDraft.value = ''
    toast.show('已清除复盘', 'info', 6000, {
      label: '撤销',
      run: async () => {
        await data.restore(prev)
        toast.show('已恢复复盘')
      }
    })
    return
  }
  await data.save('note', { day, text }, id)
  reviewDraft.value = text
  toast.show('复盘已保存')
}

/** 回车保存，Shift+回车换行；输入法组词中的回车不触发保存。 */
function onReviewEnter(e: KeyboardEvent) {
  if (e.isComposing || e.shiftKey) return
  e.preventDefault()
  void saveReview()
}
</script>

<template>
  <div class="max-w-2xl mx-auto px-4 pt-4 pb-safe">
    <!-- 顶部日期 -->
    <header class="flex items-center justify-between mb-3">
      <div class="flex items-center gap-1">
        <button class="p-2 t-sub" aria-label="前一天" @click="go(-1)"><Icon name="left" :size="20" /></button>
        <button class="text-base font-medium px-1" @click="goToday">{{ fmtDayLabel(cursor) }}</button>
        <button class="p-2 t-sub" aria-label="后一天" @click="go(1)"><Icon name="right" :size="20" /></button>
      </div>
      <div class="flex items-center gap-1">
        <span class="text-xs t-sub">
          已记录 {{ fmtShort(recorded) }}
          <span v-if="unrecorded > 0"> · 未记录 {{ fmtShort(unrecorded) }}</span>
        </span>
        <RouterLink to="/search" class="p-2 t-sub" aria-label="查找与复盘">
          <Icon name="search" :size="19" />
        </RouterLink>
      </div>
    </header>

    <TimerCard />

    <!-- 快捷入口 -->
    <section class="mt-4">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-sm font-medium">快捷记录</h2>
        <button class="btn btn-soft btn-sm" @click="openAdd()"><Icon name="plus" :size="16" /> 补记一条</button>
      </div>
      <div v-if="data.shortcuts.length" class="flex gap-2 overflow-x-auto no-scrollbar">
        <button
          v-for="s in data.shortcuts"
          :key="s.id"
          class="chip shrink-0"
          :style="`background: var(--fill); color: var(--text)`"
          @click="useShortcut(s.data)"
        >
          <span class="w-2 h-2 rounded-full" :style="{ background: catOf(s.data.categoryId)?.data.color || 'var(--sub)' }" />
          {{ s.data.label }}
        </button>
      </div>
      <p v-else class="text-xs t-sub">到「设置」添加常用活动，点一下就能记。</p>
    </section>

    <!-- 时间轴 -->
    <section class="mt-5">
      <h2 class="text-sm font-medium mb-2">时间线</h2>
      <div v-if="!clips.length && !invalid.length" class="card p-6 text-center text-sm t-sub">
        今天还没有记录。<br />点「补记一条」从 00:00 开始，之后自动接上上一条的结束时间。
      </div>

      <div v-else class="card overflow-hidden">
        <template
          v-for="item in timeline"
          :key="item.type === 'rec' ? item.c.id : item.type === 'invalid' ? `bad-${item.id}` : `gap-${item.g.start}`"
        >
          <button
            v-if="item.type === 'rec'"
            class="w-full text-left list-row transition"
            @click="openEdit(item.c.id)"
          >
            <div
              class="w-1 self-stretch rounded-full shrink-0"
              :style="{ background: catOf(item.c.categoryId)?.data.color || 'var(--sub)' }"
            />
            <div class="w-14 shrink-0 text-xs t-sub tabular-nums">
              <div>{{ fmtTime(item.c.start) }}</div>
              <div>{{ fmtTime(item.c.end) }}</div>
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-sm truncate flex items-center gap-1.5">
                <span class="truncate">{{ catOf(item.c.categoryId)?.data.name || '未分类' }}</span>
                <span
                  v-if="overlapped.has(item.c.id)"
                  class="shrink-0 text-[11px] px-1.5 py-0.5 rounded-full"
                  style="background: var(--fill); color: var(--danger)"
                >
                  与其他记录重叠
                </span>
              </div>
              <div v-if="item.c.activity || item.c.tagIds?.length" class="flex items-center gap-1.5 flex-wrap mt-0.5">
                <span v-if="item.c.activity" class="text-xs t-sub truncate">{{ item.c.activity }}</span>
                <span
                  v-for="t in tagNames(item.c.tagIds)"
                  :key="t"
                  class="text-[11px] px-1.5 py-0.5 rounded-full"
                  style="background: var(--fill); color: var(--sub)"
                >
                  {{ t }}
                </span>
              </div>
              <div v-if="item.c.note" class="text-xs t-sub mt-1 line-clamp-2">{{ item.c.note }}</div>
            </div>
            <div class="text-xs t-sub shrink-0 tabular-nums">{{ fmtShort(item.c.end - item.c.start) }}</div>
          </button>

          <button
            v-else-if="item.type === 'gap'"
            class="w-full flex items-center gap-3 px-4 py-2 text-xs t-sub border-dashed border-t border-b"
            style="border-color: var(--sep)"
            @click="openGap(item.g)"
          >
            <span class="w-1 self-stretch rounded-full" style="background: var(--sep)" />
            <span class="w-14 shrink-0 tabular-nums">{{ fmtTime(item.g.start) }}</span>
            <span>空白 {{ fmtDuration(item.g.ms) }} · 点此补记</span>
          </button>

          <button
            v-else-if="item.type === 'invalid'"
            class="w-full flex items-center gap-3 px-4 py-2 text-xs border-dashed border-t border-b"
            style="border-color: var(--danger); color: var(--danger)"
            @click="openEdit(item.id)"
          >
            <span class="w-1 self-stretch rounded-full" style="background: var(--danger)" />
            <span>时间异常 · 点击修正起止时间</span>
          </button>
        </template>
      </div>
    </section>

    <!-- 每日一句复盘 -->
    <section class="mt-5 card p-4">
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-sm font-medium">每日一句复盘</h2>
        <span class="text-xs t-sub tabular-nums">{{ fmtDate(dayStart) }}</span>
      </div>
      <textarea
        v-model="reviewDraft"
        class="input textarea mt-2"
        rows="2"
        maxlength="300"
        placeholder="用一句话记下今天最值得记住的事、一个教训或一个决定…"
        @keydown.enter="onReviewEnter"
      ></textarea>
      <div class="flex items-center justify-between mt-2 gap-2">
        <span class="text-[11px] t-sub">
          {{ reviewSaved ? '已保存，会汇总到月报 / 年报的复盘摘录' : '随记录同步；回车保存，Shift+回车换行' }}
        </span>
        <button class="btn btn-primary btn-sm shrink-0" :disabled="!reviewDirty" @click="saveReview">
          {{ reviewDirty ? '保存复盘' : '已保存' }}
        </button>
      </div>
    </section>

    <RecordSheet
      :open="sheet"
      :record-id="editId"
      :draft="draft"
      :hint="hint"
      :next-record-id="nextId"
      :day-ts="dayStart"
      @close="sheet = false"
    />
  </div>
</template>
