<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from '../components/Icon.vue'
import TimerCard from '../components/TimerCard.vue'
import RecordSheet from '../components/RecordSheet.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import type { RecordData, Shortcut } from '../types'
import { clipRecords, dayCoverageEnd, gapsOf, totalMs } from '../utils/stats'
import {
  DAY,
  MIN,
  endOfDay,
  fmtDayLabel,
  fmtDuration,
  fmtShort,
  fmtTime,
  isSameDay,
  shift,
  startOfDay
} from '../utils/time'

const data = useDataStore()
const toast = useToastStore()

const cursor = ref(startOfDay(Date.now()))

const dayStart = computed(() => startOfDay(cursor.value))
const dayEnd = computed(() => endOfDay(cursor.value))
const isToday = computed(() => isSameDay(cursor.value, Date.now()))

const clips = computed(() => clipRecords(data.records, dayStart.value, dayEnd.value))
const gaps = computed(() => gapsOf(clips.value, dayStart.value, dayCoverageEnd(dayStart.value, dayEnd.value)))
const recorded = computed(() => totalMs(clips.value))
const unrecorded = computed(() => gaps.value.reduce((a, g) => a + g.ms, 0))

/** 时间线：记录与空白按时间顺序交织。 */
const timeline = computed(() => {
  const items: Array<
    | { type: 'rec'; start: number; c: (typeof clips.value)[number] }
    | { type: 'gap'; start: number; g: (typeof gaps.value)[number] }
  > = []
  for (const c of clips.value) items.push({ type: 'rec', start: c.start, c })
  for (const g of gaps.value) items.push({ type: 'gap', start: g.start, g })
  return items.sort((a, b) => a.start - b.start)
})

/** 上一条结束时间（当天最后一条的结束），补记默认承接它。 */
const lastEnd = computed(() => (clips.value.length ? clips.value[clips.value.length - 1].end : 0))

const sheet = ref(false)
const editId = ref<string | undefined>(undefined)
const draft = ref<Partial<RecordData> | undefined>(undefined)
const nextId = ref<string | undefined>(undefined)

function defaultDraft(base?: Partial<RecordData>): Partial<RecordData> {
  const now = Date.now()
  let start = lastEnd.value && lastEnd.value <= now ? lastEnd.value : now - 30 * MIN
  if (start < dayStart.value) start = dayStart.value
  let end = Math.max(now, start + MIN)
  if (end > dayEnd.value) end = dayEnd.value
  return { start, end, ...base }
}

function openAdd(base?: Partial<RecordData>) {
  editId.value = undefined
  nextId.value = undefined
  draft.value = defaultDraft(base)
  sheet.value = true
}

function openEdit(id: string) {
  const idx = clips.value.findIndex((c) => c.id === id)
  const next = idx >= 0 ? clips.value[idx + 1] : undefined
  editId.value = id
  nextId.value = next?.id
  draft.value = undefined
  sheet.value = true
}

function openGap(g: { start: number; end: number }) {
  editId.value = undefined
  nextId.value = undefined
  draft.value = { start: g.start, end: g.end }
  sheet.value = true
}

/** 快捷按钮：间隔不大时一键生成，间隔过大时先预填表单确认。 */
async function useShortcut(s: Shortcut) {
  const d = defaultDraft({ activity: s.activity, categoryId: s.categoryId })
  const gap = d.end! - d.start!
  if (gap > 2 * 60 * MIN) {
    openAdd({ activity: s.activity, categoryId: s.categoryId })
    toast.show('空白超过 2 小时，请确认起止时间')
    return
  }
  await data.save('record', {
    activity: s.activity,
    categoryId: s.categoryId,
    tagIds: [],
    start: d.start!,
    end: d.end!,
    note: ''
  })
  toast.show('已记录，点条目可调整')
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
      <div class="text-xs t-sub">
        已记录 {{ fmtShort(recorded) }}
        <span v-if="unrecorded > 0"> · 未记录 {{ fmtShort(unrecorded) }}</span>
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
      <div v-if="!clips.length" class="card p-6 text-center text-sm t-sub">
        今天还没有记录。<br />做完一件事，点「补记一条」——开始时间会自动接上上一条。
      </div>

      <div v-else class="card overflow-hidden">
        <template v-for="item in timeline" :key="item.type === 'rec' ? item.c.id : `gap-${item.g.start}`">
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
              <div class="text-sm truncate">{{ item.c.activity }}</div>
              <div class="flex items-center gap-1.5 flex-wrap mt-0.5">
                <span class="text-xs t-sub">{{ catOf(item.c.categoryId)?.data.name || '未分类' }}</span>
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
            v-else
            class="w-full flex items-center gap-3 px-4 py-2 text-xs t-sub border-dashed border-t border-b"
            style="border-color: var(--sep)"
            @click="openGap(item.g)"
          >
            <span class="w-1 self-stretch rounded-full" style="background: var(--sep)" />
            <span class="w-14 shrink-0 tabular-nums">{{ fmtTime(item.g.start) }}</span>
            <span>空白 {{ fmtDuration(item.g.ms) }} · 点此补记</span>
          </button>
        </template>
      </div>
    </section>

    <RecordSheet
      :open="sheet"
      :record-id="editId"
      :draft="draft"
      :next-record-id="nextId"
      @close="sheet = false"
    />
  </div>
</template>
