<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Icon from '../components/Icon.vue'
import DayRing from '../components/DayRing.vue'
import CategoryDonut from '../components/CategoryDonut.vue'
import TrendChart from '../components/TrendChart.vue'
import { useDataStore } from '../stores/data'
import type { Period } from '../types'
import {
  byActivity,
  byCategory,
  clipRecords,
  dailySeries,
  dayCoverageEnd,
  gapsOf,
  totalMs
} from '../utils/stats'
import { fmtDuration, fmtRangeLabel, fmtShort, rangeOf, shift, startOfDay } from '../utils/time'

const data = useDataStore()

const now = () => Date.now() + data.serverOffset

const period = ref<Period>('day')
const cursor = ref(startOfDay(Date.now()))
const drill = ref<string | null>(null)
const trendCat = ref<string | null>(null)

const range = computed(() => rangeOf(period.value, cursor.value))
const from = computed(() => range.value[0])
const to = computed(() => range.value[1])

const clips = computed(() => clipRecords(data.records, from.value, to.value))
const buckets = computed(() => byCategory(clips.value))
const total = computed(() => totalMs(clips.value))
const gaps = computed(() =>
  period.value === 'day' ? gapsOf(clips.value, from.value, dayCoverageEnd(from.value, to.value, now())) : []
)
const unrecorded = computed(() => gaps.value.reduce((a, g) => a + g.ms, 0))
const points = computed(() => dailySeries(clips.value, from.value, to.value))
const categoryNames = computed(() =>
  Object.fromEntries(Object.entries(data.categoryMap).map(([id, c]) => [id, c.data.name]))
)
const ranking = computed(() => byActivity(clips.value, undefined, 10, categoryNames.value))
const drillItems = computed(() =>
  drill.value ? byActivity(clips.value, drill.value, 20, categoryNames.value) : []
)

const coverage = computed(() => {
  const span = to.value - from.value
  const covered = period.value === 'day' ? dayCoverageEnd(from.value, to.value, now()) - from.value : span
  if (!covered) return 0
  return Math.min(1, total.value / covered)
})

watch(period, () => {
  drill.value = null
  trendCat.value = null
})

function go(dir: 1 | -1) {
  cursor.value = startOfDay(shift(period.value, cursor.value, dir))
}

function catName(id: string) {
  return data.categoryMap[id]?.data.name || '未分类'
}

function catColor(id: string) {
  return data.categoryMap[id]?.data.color || 'var(--sub)'
}

function maxMs(list: { ms: number }[]) {
  return Math.max(1, ...list.map((i) => i.ms))
}
</script>

<template>
  <div class="max-w-2xl mx-auto px-4 pt-4 pb-safe space-y-4">
    <!-- 周期切换 -->
    <header class="flex items-center justify-between gap-2">
      <div class="seg">
        <button :class="{ on: period === 'day' }" @click="period = 'day'">日</button>
        <button :class="{ on: period === 'week' }" @click="period = 'week'">周</button>
        <button :class="{ on: period === 'month' }" @click="period = 'month'">月</button>
      </div>
      <div class="flex items-center gap-1">
        <button class="p-2 t-sub" aria-label="上一个" @click="go(-1)"><Icon name="left" :size="18" /></button>
        <span class="text-sm font-medium">{{ fmtRangeLabel(period, cursor) }}</span>
        <button class="p-2 t-sub" aria-label="下一个" @click="go(1)"><Icon name="right" :size="18" /></button>
      </div>
    </header>

    <!-- 概览 -->
    <section class="card p-4 grid grid-cols-3 gap-2 text-center">
      <div>
        <div class="text-xs t-sub">已记录</div>
        <div class="text-base font-medium mt-0.5">{{ fmtShort(total) }}</div>
      </div>
      <div>
        <div class="text-xs t-sub">{{ period === 'day' ? '未记录' : '记录条数' }}</div>
        <div class="text-base font-medium mt-0.5">
          {{ period === 'day' ? fmtShort(unrecorded) : clips.length }}
        </div>
      </div>
      <div>
        <div class="text-xs t-sub">记录率</div>
        <div class="text-base font-medium mt-0.5">{{ Math.round(coverage * 100) }}%</div>
      </div>
    </section>

    <!-- 24 小时环形图（仅日） -->
    <section v-if="period === 'day'" class="card p-4">
      <div class="flex items-center justify-between mb-1">
        <h2 class="text-sm font-medium">24 小时分布</h2>
        <span v-if="unrecorded > 0" class="text-xs t-sub">空白 {{ fmtDuration(unrecorded) }}</span>
      </div>
      <DayRing :clips="clips" :gaps="gaps" />
      <p v-if="!clips.length" class="text-xs t-sub text-center">还没有记录</p>
    </section>

    <!-- 分类占比 -->
    <section class="card p-4">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-sm font-medium">分类占比</h2>
        <span class="text-xs t-sub">点分类可下钻</span>
      </div>
      <div v-if="buckets.length">
        <CategoryDonut :buckets="buckets" />
        <div class="mt-3 space-y-2">
          <button
            v-for="b in buckets"
            :key="b.key"
            class="w-full text-left"
            @click="drill = drill === b.key ? null : b.key"
          >
            <div class="flex items-center justify-between text-sm">
              <span class="flex items-center gap-2 min-w-0">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: catColor(b.key) }" />
                <span class="truncate">{{ catName(b.key) }}</span>
                <span class="text-xs t-sub">{{ b.count }} 条</span>
              </span>
              <span class="tabular-nums shrink-0">
                {{ fmtDuration(b.ms) }}
                <span class="t-sub text-xs ml-1">{{ Math.round(b.pct * 100) }}%</span>
              </span>
            </div>
            <div class="h-1.5 rounded-full mt-1.5 overflow-hidden" style="background: var(--fill)">
              <div
                class="h-full rounded-full"
                :style="{ width: `${Math.max(2, b.pct * 100)}%`, background: catColor(b.key) }"
              />
            </div>
          </button>
        </div>
      </div>
      <p v-else class="text-sm t-sub py-6 text-center">这个周期没有记录</p>
    </section>

    <!-- 分类下钻 -->
    <section v-if="drill" class="card p-4">
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-sm font-medium flex items-center gap-2">
          <span class="w-2.5 h-2.5 rounded-full" :style="{ background: catColor(drill) }" />
          {{ catName(drill) }} · 活动构成
        </h2>
        <button class="text-xs t-sub" @click="drill = null">收起</button>
      </div>
      <div class="space-y-2">
        <div v-for="a in drillItems" :key="a.key">
          <div class="flex items-center justify-between text-sm">
            <span class="truncate">{{ a.key }}</span>
            <span class="tabular-nums shrink-0">
              {{ fmtDuration(a.ms) }}
              <span class="t-sub text-xs ml-1">{{ Math.round(a.pct * 100) }}%</span>
            </span>
          </div>
          <div class="h-1.5 rounded-full mt-1 overflow-hidden" style="background: var(--fill)">
            <div
              class="h-full rounded-full"
              :style="{ width: `${(a.ms / maxMs(drillItems)) * 100}%`, background: catColor(drill) }"
            />
          </div>
        </div>
      </div>
    </section>

    <!-- 趋势（周/月） -->
    <section v-if="period !== 'day'" class="card p-4">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-sm font-medium">趋势</h2>
        <span class="text-xs t-sub">选分类看变化</span>
      </div>
      <div class="flex gap-2 overflow-x-auto no-scrollbar pb-2">
        <button
          class="chip shrink-0"
          :style="trendCat === null ? 'background: var(--accent); color:#fff' : 'background: var(--fill)'"
          @click="trendCat = null"
        >
          全部
        </button>
        <button
          v-for="b in buckets"
          :key="b.key"
          class="chip shrink-0"
          :style="
            trendCat === b.key
              ? `background:${catColor(b.key)}; color:#fff`
              : 'background: var(--fill); color: var(--text)'
          "
          @click="trendCat = b.key"
        >
          {{ catName(b.key) }}
        </button>
      </div>
      <TrendChart :points="points" :category-id="trendCat" />
    </section>

    <!-- 活动排行 -->
    <section class="card p-4">
      <h2 class="text-sm font-medium mb-3">活动排行</h2>
      <div v-if="ranking.length" class="space-y-2">
        <div v-for="(a, i) in ranking" :key="a.key" class="flex items-center gap-3">
          <span class="w-5 text-xs t-sub tabular-nums">{{ i + 1 }}</span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between text-sm">
              <span class="truncate">{{ a.key }}</span>
              <span class="tabular-nums shrink-0 t-sub text-xs">{{ fmtDuration(a.ms) }} · {{ a.count }}次</span>
            </div>
            <div class="h-1.5 rounded-full mt-1 overflow-hidden" style="background: var(--fill)">
              <div
                class="h-full rounded-full"
                :style="{ width: `${(a.ms / maxMs(ranking)) * 100}%`, background: 'var(--accent)' }"
              />
            </div>
          </div>
        </div>
      </div>
      <p v-else class="text-sm t-sub py-4 text-center">这个周期没有记录</p>
    </section>
  </div>
</template>
