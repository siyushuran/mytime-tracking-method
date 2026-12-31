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
  byTag,
  clipRecords,
  dailySeries,
  dayCoverageEnd,
  gapsOf,
  totalMs,
  unrecordedMs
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
const coverageEnd = computed(() => dayCoverageEnd(from.value, to.value, now()))
const gaps = computed(() => (period.value === 'day' ? gapsOf(clips.value, from.value, coverageEnd.value) : []))
/**
 * 「未记录」用统计口径（区间总长 − 并集），与「已记录」「记录率」同源。
 * gaps 只是展示（< 5 分钟的碎空白不画条，见 AC-25），拿它当统计会让
 * 「已记录 + 未记录 ≠ 区间总长」。
 * 周/月同样以 coverageEnd 为右界：未来时段不算未记录。
 */
const unrecorded = computed(() => unrecordedMs(clips.value, from.value, coverageEnd.value))
const points = computed(() => dailySeries(clips.value, from.value, to.value))
const tagBuckets = computed(() =>
  byTag(clips.value)
    .filter((b) => data.tagMap[b.key])
    .slice(0, 8)
)
const categoryNames = computed(() =>
  Object.fromEntries(Object.entries(data.categoryMap).map(([id, c]) => [id, c.data.name]))
)
const drillItems = computed(() =>
  drill.value ? byActivity(clips.value, drill.value, 20, categoryNames.value) : []
)

/** 当前周期对应的目标进度（仅显示与当前日/周/月视图同周期的目标）。 */
const goalRows = computed(() => {
  const spent = new Map(buckets.value.map((b) => [b.key, b.ms]))
  return data.goals
    .filter((g) => g.data.period === period.value && data.categoryMap[g.data.categoryId])
    .map((g) => {
      const target = g.data.minutes * 60_000
      const ms = spent.get(g.data.categoryId) || 0
      return {
        id: g.id,
        categoryId: g.data.categoryId,
        target,
        ms,
        pct: target > 0 ? ms / target : 0,
        left: Math.max(0, target - ms),
        over: Math.max(0, ms - target)
      }
    })
})

const coverage = computed(() => {
  // 周/月分母同样截止到当前时刻：未来日期不是「未记录」。
  const covered = coverageEnd.value - from.value
  if (covered <= 0) return 0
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
        <RouterLink to="/search" class="p-2 t-sub" aria-label="查找与复盘">
          <Icon name="search" :size="18" />
        </RouterLink>
        <button class="p-2 t-sub" aria-label="上一个" @click="go(-1)"><Icon name="left" :size="18" /></button>
        <span class="text-sm font-medium">{{ fmtRangeLabel(period, cursor) }}</span>
        <button class="p-2 t-sub" aria-label="下一个" @click="go(1)"><Icon name="right" :size="18" /></button>
      </div>
    </header>

    <!-- 概览 -->
    <section class="card p-4">
      <div class="grid grid-cols-3 gap-2 text-center">
        <div>
          <div class="text-xs t-sub">已记录</div>
          <div class="text-base font-medium mt-0.5">{{ fmtShort(total) }}</div>
        </div>
        <div>
          <div class="text-xs t-sub">未记录</div>
          <div class="text-base font-medium mt-0.5">{{ fmtShort(unrecorded) }}</div>
        </div>
        <div>
          <div class="text-xs t-sub">记录率</div>
          <div class="text-base font-medium mt-0.5">{{ Math.round(coverage * 100) }}%</div>
        </div>
      </div>
      <p class="text-[11px] t-sub mt-2 text-center">
        已记录 / 未记录 / 记录率按去重后的时间覆盖计算（重叠时段只算一次）
        <template v-if="period !== 'day'">；周/月统计到当前时刻，不含未来时段</template>
      </p>
    </section>

    <!-- 目标进度 -->
    <section v-if="goalRows.length" class="card p-4">
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-sm font-medium">目标进度</h2>
        <span class="text-xs t-sub">按{{ period === 'day' ? '日' : period === 'week' ? '周' : '月' }}目标</span>
      </div>
      <div class="space-y-3">
        <div v-for="g in goalRows" :key="g.id">
          <div class="flex items-center justify-between text-sm gap-2">
            <span class="flex items-center gap-2 min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: catColor(g.categoryId) }" />
              <span class="truncate">{{ catName(g.categoryId) }}</span>
            </span>
            <span class="tabular-nums shrink-0 text-xs">
              {{ fmtDuration(g.ms) }} / {{ fmtDuration(g.target) }}
              <span class="t-sub ml-1">{{ Math.round(g.pct * 100) }}%</span>
            </span>
          </div>
          <div class="h-1.5 rounded-full mt-1.5 overflow-hidden" style="background: var(--fill)">
            <div
              class="h-full rounded-full"
              :style="{
                width: `${Math.min(100, Math.max(2, g.pct * 100))}%`,
                background: g.over > 0 ? 'var(--danger)' : catColor(g.categoryId)
              }"
            />
          </div>
          <div class="text-[11px] t-sub mt-1">
            <template v-if="g.ms <= 0">尚未投入</template>
            <template v-else-if="g.over > 0">已达成，超出 {{ fmtDuration(g.over) }}</template>
            <template v-else>还差 {{ fmtDuration(g.left) }}</template>
          </div>
        </div>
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
        <span class="text-xs t-sub">按投入时长 · 点分类可下钻</span>
      </div>
      <div v-if="buckets.length">
        <CategoryDonut :buckets="buckets" />
        <div class="mt-3 space-y-2">
          <button
            v-for="(b, i) in buckets"
            :key="b.key"
            class="w-full text-left flex items-center gap-3"
            @click="drill = drill === b.key ? null : b.key"
          >
            <span class="w-5 text-xs t-sub tabular-nums shrink-0">{{ i + 1 }}</span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between text-sm">
                <span class="flex items-center gap-2 min-w-0">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: catColor(b.key) }" />
                  <span class="truncate">{{ catName(b.key) }}</span>
                  <span class="text-xs t-sub shrink-0">{{ b.count }} 条</span>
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

    <!-- 标签耗时 -->
    <section v-if="tagBuckets.length" class="card p-4">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-sm font-medium">标签耗时</h2>
        <span class="text-xs t-sub">一条记录多个标签时分别计入</span>
      </div>
      <div class="space-y-2">
        <div v-for="b in tagBuckets" :key="b.key">
          <div class="flex items-center justify-between text-sm gap-2">
            <span class="truncate">{{ data.tagMap[b.key]?.data.name || '未命名标签' }}</span>
            <span class="tabular-nums shrink-0">
              {{ fmtDuration(b.ms) }}
              <span class="t-sub text-xs ml-1">{{ Math.round(b.pct * 100) }}%</span>
            </span>
          </div>
          <div class="h-1.5 rounded-full mt-1 overflow-hidden" style="background: var(--fill)">
            <div
              class="h-full rounded-full"
              :style="{ width: `${(b.ms / maxMs(tagBuckets)) * 100}%`, background: 'var(--accent)' }"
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

    <!-- 月报 / 年报入口 -->
    <RouterLink
      to="/report"
      class="card p-4 flex items-center gap-3"
      style="text-decoration: none"
    >
      <Icon name="list" :size="20" class="t-sub shrink-0" />
      <div class="min-w-0 flex-1">
        <div class="text-sm font-medium" style="color: var(--text)">月报 / 年报</div>
        <div class="text-xs t-sub mt-0.5">周期总结、Top 活动、目标达成与复盘摘录，可打印为 PDF</div>
      </div>
      <Icon name="right" :size="16" class="t-sub shrink-0" />
    </RouterLink>
  </div>
</template>
