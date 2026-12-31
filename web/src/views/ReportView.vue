<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import CategoryDonut from '../components/CategoryDonut.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import {
  byActivity,
  byCategory,
  byTag,
  clipRecords,
  dailySeries,
  dayCoverageEnd,
  monthlySeries,
  totalMs,
  unrecordedMs
} from '../utils/stats'
import {
  MIN,
  addDays,
  addMonths,
  fmtDate,
  fmtDuration,
  fmtRangeLabel,
  rangeOf,
  startOfDay,
  startOfMonth
} from '../utils/time'

type ReportPeriod = 'month' | 'year'

const data = useDataStore()
const toast = useToastStore()
const router = useRouter()

const period = ref<ReportPeriod>('month')
const cursor = ref(startOfMonth(Date.now()))

const now = () => Date.now() + data.serverOffset

const range = computed<[number, number]>(() => {
  if (period.value === 'month') return rangeOf('month', cursor.value)
  const y = new Date(cursor.value).getFullYear()
  return [new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime()]
})
const from = computed(() => range.value[0])
const to = computed(() => range.value[1])
const coveredEnd = computed(() => dayCoverageEnd(from.value, to.value, now()))
const coveredMs = computed(() => Math.max(0, coveredEnd.value - from.value))

const title = computed(() =>
  period.value === 'month'
    ? `${fmtRangeLabel('month', cursor.value)} 月报`
    : `${new Date(cursor.value).getFullYear()} 年 年报`
)
const rangeLabel = computed(() =>
  period.value === 'month' ? fmtRangeLabel('month', cursor.value) : `${new Date(cursor.value).getFullYear()} 年`
)

function go(dir: 1 | -1) {
  if (period.value === 'month') cursor.value = startOfMonth(addMonths(cursor.value, dir))
  else cursor.value = new Date(new Date(cursor.value).getFullYear() + dir, 0, 1).getTime()
}
function goCurrent() {
  cursor.value = startOfMonth(now())
}

/** 已过自然日天数（含当前部分日），用于日均与同期对比。 */
function countDays(start: number, end: number): number {
  if (end <= start) return 0
  let d = startOfDay(start)
  let n = 0
  while (d < end && n < 400) {
    n++
    d = addDays(d, 1)
  }
  return n
}

const clips = computed(() => clipRecords(data.records, from.value, coveredEnd.value))
const total = computed(() => totalMs(clips.value))
const unrecorded = computed(() => unrecordedMs(clips.value, from.value, coveredEnd.value))
const rate = computed(() => (coveredMs.value > 0 ? Math.min(1, total.value / coveredMs.value) : 0))
const elapsedDays = computed(() => countDays(from.value, coveredEnd.value))
const cutoffText = computed(() => {
  if (coveredEnd.value <= from.value) return '尚未开始'
  if (coveredEnd.value >= to.value) return fmtDate(addDays(to.value, -1))
  return fmtDate(now())
})
const dailyAvg = computed(() => (elapsedDays.value > 0 ? total.value / elapsedDays.value : 0))

/** 上期同期：取与本期相同的已过天数（日历运算），用于总时长 / 日均 / 记录率对比。 */
const prev = computed(() => {
  if (elapsedDays.value <= 0) {
    return { days: 0, total: 0, rate: 0, daily: 0 }
  }
  let pFrom: number
  let pTo: number
  if (period.value === 'month') {
    pFrom = startOfMonth(addMonths(from.value, -1))
    pTo = from.value
  } else {
    const y = new Date(from.value).getFullYear()
    pFrom = new Date(y - 1, 0, 1).getTime()
    pTo = from.value
  }
  let pEnd = addDays(pFrom, elapsedDays.value)
  if (pEnd > pTo) pEnd = pTo
  const pClips = clipRecords(data.records, pFrom, pEnd)
  const pTotal = totalMs(pClips)
  const pDays = countDays(pFrom, pEnd)
  const pMs = Math.max(0, pEnd - pFrom)
  return {
    days: pDays,
    total: pTotal,
    rate: pMs > 0 ? Math.min(1, pTotal / pMs) : 0,
    daily: pDays > 0 ? pTotal / pDays : 0
  }
})

function pctDelta(cur: number, base: number): number | null {
  return base > 0 ? (cur - base) / base : null
}
function fmtPctDelta(d: number | null): string {
  if (d === null) return '—'
  const v = Math.round(d * 100)
  return `${v > 0 ? '+' : ''}${v}%`
}
const totalDelta = computed(() => pctDelta(total.value, prev.value.total))
const dailyDelta = computed(() => pctDelta(dailyAvg.value, prev.value.daily))
const rateDeltaPt = computed(() => {
  if (coveredMs.value <= 0 || prev.value.days <= 0) return null
  return (rate.value - prev.value.rate) * 100
})
function fmtPtDelta(d: number | null): string {
  if (d === null) return '—'
  const v = Math.round(d)
  return `${v > 0 ? '+' : ''}${v}pt`
}

const buckets = computed(() => byCategory(clips.value))
const categoryNames = computed(() =>
  Object.fromEntries(Object.entries(data.categoryMap).map(([id, c]) => [id, c.data.name]))
)
const topActivities = computed(() => byActivity(clips.value, undefined, 10, categoryNames.value))
const tagBuckets = computed(() =>
  byTag(clips.value)
    .filter((b) => data.tagMap[b.key])
    .slice(0, 8)
)

/** 趋势：月报按日、年报按月；仅到当前时刻（未来时段不画空柱）。 */
const trend = computed(() => {
  const pts =
    period.value === 'month'
      ? dailySeries(clips.value, from.value, coveredEnd.value)
      : monthlySeries(clips.value, from.value, coveredEnd.value)
  const max = Math.max(1, ...pts.map((p) => p.total))
  return pts.map((p) => {
    const d = new Date(p.day)
    const label = period.value === 'month' ? String(d.getDate()) : `${d.getMonth() + 1}月`
    const showLabel = period.value === 'month' ? d.getDate() === 1 || d.getDate() % 5 === 0 : true
    const tip =
      period.value === 'month'
        ? `${fmtDate(p.day)} · ${fmtDuration(p.total)}`
        : `${d.getFullYear()}年${d.getMonth() + 1}月 · ${fmtDuration(p.total)}`
    return { key: p.day, label, showLabel, tip, total: p.total, pct: (p.total / max) * 100 }
  })
})

/** 目标：月报看月度目标完成度；年报按月目标统计「达标月份数 / 已过月份数」。 */
const goalRows = computed(() => {
  const monthGoals = data.goals.filter(
    (g) => g.data.period === 'month' && data.categoryMap[g.data.categoryId]
  )
  if (period.value === 'month') {
    const spent = new Map(buckets.value.map((b) => [b.key, b.ms]))
    return monthGoals.map((g) => {
      const target = g.data.minutes * MIN
      const ms = spent.get(g.data.categoryId) || 0
      return {
        id: g.id,
        categoryId: g.data.categoryId,
        target,
        ms,
        pct: target > 0 ? ms / target : 0,
        note:
          ms <= 0
            ? '尚未投入'
            : ms > target
              ? `已达成，超出 ${fmtDuration(ms - target)}`
              : ms === target
                ? '刚好达成'
                : `还差 ${fmtDuration(target - ms)}`
      }
    })
  }
  const monthly = monthlySeries(clips.value, from.value, coveredEnd.value)
  return monthGoals.map((g) => {
    const target = g.data.minutes * MIN
    let achieved = 0
    let spent = 0
    for (const m of monthly) {
      const ms = m.byCat[g.data.categoryId] || 0
      spent += ms
      if (target > 0 && ms >= target) achieved++
    }
    const annualTarget = target * 12
    return {
      id: g.id,
      categoryId: g.data.categoryId,
      target: annualTarget,
      ms: spent,
      pct: annualTarget > 0 ? spent / annualTarget : 0,
      note: `月目标达标 ${achieved} / ${monthly.length} 个月 · 年累计 ${fmtDuration(spent)}`
    }
  })
})

const periodReviews = computed(() =>
  data.reviews
    .filter((r) => r.data.day >= from.value && r.data.day < to.value)
    .sort((a, b) => b.data.day - a.data.day)
)

function catName(id: string): string {
  return data.categoryMap[id]?.data.name || '未分类'
}
function catColor(id: string): string {
  return data.categoryMap[id]?.data.color || 'var(--sub)'
}

function summaryText(): string {
  const lines: string[] = [`【${title.value}】`]
  lines.push(
    `已记录 ${fmtDuration(total.value)} · 未记录 ${fmtDuration(unrecorded.value)} · 记录率 ${Math.round(
      rate.value * 100
    )}% · 日均 ${fmtDuration(dailyAvg.value)}`
  )
  lines.push(
    `较上期同期：总时长 ${fmtPctDelta(totalDelta.value)} · 日均 ${fmtPctDelta(dailyDelta.value)} · 记录率 ${fmtPtDelta(
      rateDeltaPt.value
    )}`
  )
  if (buckets.value.length) {
    lines.push(
      '分类：' +
        buckets.value
          .slice(0, 6)
          .map((b) => `${catName(b.key)} ${fmtDuration(b.ms)} (${Math.round(b.pct * 100)}%)`)
          .join('、')
    )
  }
  if (topActivities.value.length) {
    lines.push(
      'Top 活动：' +
        topActivities.value
          .slice(0, 5)
          .map((a) => `${a.key} ${fmtDuration(a.ms)}`)
          .join('、')
    )
  }
  if (periodReviews.value.length) {
    lines.push(
      '复盘摘录：' +
        periodReviews.value
          .slice(0, 3)
          .map((r) => `${fmtDate(r.data.day)} ${r.data.text}`)
          .join(' ｜ ')
    )
  }
  return lines.join('\n')
}

async function copySummary() {
  try {
    await navigator.clipboard.writeText(summaryText())
    toast.show('报告摘要已复制')
  } catch {
    toast.show('复制失败，请手动选择页面文本', 'error')
  }
}

function printReport() {
  window.print()
}
</script>

<template>
  <div class="max-w-2xl mx-auto px-4 pt-4 pb-safe space-y-4 print:max-w-none print:p-0 print:space-y-3">
    <header class="flex items-center justify-between gap-2 print:hidden">
      <div class="flex items-center gap-1">
        <button class="p-2 t-sub" aria-label="返回统计" @click="router.push('/stats')">
          <Icon name="left" :size="20" />
        </button>
        <h1 class="text-base font-medium">月报 / 年报</h1>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn btn-ghost btn-sm" @click="copySummary">复制摘要</button>
        <button class="btn btn-soft btn-sm" @click="printReport">
          <Icon name="download" :size="15" /> 打印 / PDF
        </button>
      </div>
    </header>

    <div class="flex items-center justify-between gap-2 print:hidden">
      <div class="seg">
        <button :class="{ on: period === 'month' }" @click="period = 'month'">月报</button>
        <button :class="{ on: period === 'year' }" @click="period = 'year'">年报</button>
      </div>
      <div class="flex items-center gap-1">
        <button class="p-2 t-sub" aria-label="上一个" @click="go(-1)"><Icon name="left" :size="18" /></button>
        <button class="text-sm font-medium px-1" title="回到本期" @click="goCurrent">{{ rangeLabel }}</button>
        <button class="p-2 t-sub" aria-label="下一个" @click="go(1)"><Icon name="right" :size="18" /></button>
      </div>
    </div>

    <!-- 打印时也显示的报告标题 -->
    <div class="flex items-baseline justify-between gap-2">
      <h2 class="text-lg font-medium">{{ title }}</h2>
      <span class="text-[11px] t-sub">数据截止 {{ cutoffText }}</span>
    </div>

    <!-- 概览 -->
    <section class="card p-4 break-inside-avoid">
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
        <div>
          <div class="text-xs t-sub">已记录</div>
          <div class="text-base font-medium mt-0.5 tabular-nums">{{ fmtDuration(total) }}</div>
        </div>
        <div>
          <div class="text-xs t-sub">未记录</div>
          <div class="text-base font-medium mt-0.5 tabular-nums">{{ fmtDuration(unrecorded) }}</div>
        </div>
        <div>
          <div class="text-xs t-sub">记录率</div>
          <div class="text-base font-medium mt-0.5 tabular-nums">{{ Math.round(rate * 100) }}%</div>
        </div>
        <div>
          <div class="text-xs t-sub">日均记录</div>
          <div class="text-base font-medium mt-0.5 tabular-nums">{{ fmtDuration(dailyAvg) }}</div>
        </div>
      </div>
      <div class="mt-3 pt-3 border-t text-xs t-sub flex flex-wrap gap-x-4 gap-y-1" style="border-color: var(--sep)">
        <span>
          较上期同期：总时长
          <b class="font-medium" style="color: var(--text)">{{ fmtPctDelta(totalDelta) }}</b>
        </span>
        <span>
          日均
          <b class="font-medium" style="color: var(--text)">{{ fmtPctDelta(dailyDelta) }}</b>
        </span>
        <span>
          记录率
          <b class="font-medium" style="color: var(--text)">{{ fmtPtDelta(rateDeltaPt) }}</b>
        </span>
      </div>
      <p class="text-[11px] t-sub mt-2">
        已记录 / 未记录 / 记录率按去重后的时间覆盖计算；统计到当前时刻（共 {{ elapsedDays }} 天），不含未来时段；日均 = 已记录 ÷ 已过天数。
      </p>
    </section>

    <!-- 趋势 -->
    <section class="card p-4 break-inside-avoid">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-sm font-medium">时长趋势</h2>
        <span class="text-xs t-sub">{{ period === 'month' ? '按日' : '按月' }} · 悬停看时长</span>
      </div>
      <template v-if="trend.length">
        <div class="flex items-end gap-[3px] h-32 mt-2">
          <div v-for="t in trend" :key="t.key" class="flex-1 min-w-0 h-full flex flex-col justify-end" :title="t.tip">
            <div
              class="w-full rounded-t"
              :style="{
                height: t.total > 0 ? `${Math.max(2, t.pct)}%` : '0%',
                background: 'var(--accent)',
                opacity: t.total > 0 ? 1 : 0.15
              }"
            ></div>
          </div>
        </div>
        <div class="flex gap-[3px] mt-1">
          <div
            v-for="t in trend"
            :key="t.key"
            class="flex-1 min-w-0 text-center text-[10px] t-sub tabular-nums whitespace-nowrap"
          >
            <template v-if="t.showLabel">{{ t.label }}</template>
          </div>
        </div>
      </template>
      <p v-else class="text-sm t-sub py-6 text-center">这个周期还没有记录</p>
    </section>

    <!-- 分类分配 -->
    <section class="card p-4 break-inside-avoid">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-sm font-medium">分类分配</h2>
        <span class="text-xs t-sub">按投入时长</span>
      </div>
      <template v-if="buckets.length">
        <CategoryDonut :buckets="buckets" />
        <div class="mt-3 space-y-2">
          <div v-for="(b, i) in buckets" :key="b.key" class="flex items-center gap-3">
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
          </div>
        </div>
      </template>
      <p v-else class="text-sm t-sub py-6 text-center">这个周期没有记录</p>
    </section>

    <!-- Top 活动 -->
    <section v-if="topActivities.length" class="card p-4 break-inside-avoid">
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-sm font-medium">Top 活动</h2>
        <span class="text-xs t-sub">同名活动合并统计</span>
      </div>
      <div class="space-y-2">
        <div v-for="(a, i) in topActivities" :key="a.key">
          <div class="flex items-center justify-between text-sm gap-2">
            <span class="truncate">
              <span class="text-xs t-sub mr-1.5 tabular-nums">{{ i + 1 }}</span>{{ a.key }}
            </span>
            <span class="tabular-nums shrink-0">
              {{ fmtDuration(a.ms) }}
              <span class="t-sub text-xs ml-1">{{ Math.round(a.pct * 100) }}%</span>
            </span>
          </div>
          <div class="h-1.5 rounded-full mt-1 overflow-hidden" style="background: var(--fill)">
            <div
              class="h-full rounded-full"
              :style="{ width: `${(a.ms / topActivities[0].ms) * 100}%`, background: 'var(--accent)' }"
            />
          </div>
        </div>
      </div>
    </section>

    <!-- 标签耗时 -->
    <section v-if="tagBuckets.length" class="card p-4 break-inside-avoid">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-sm font-medium">标签耗时</h2>
        <span class="text-xs t-sub">一条记录多个标签时分别计入</span>
      </div>
      <div class="space-y-2">
        <div v-for="b in tagBuckets" :key="b.key" class="flex items-center justify-between text-sm gap-2">
          <span class="truncate">{{ data.tagMap[b.key]?.data.name || '未命名标签' }}</span>
          <span class="tabular-nums shrink-0">{{ fmtDuration(b.ms) }}</span>
        </div>
      </div>
    </section>

    <!-- 目标 -->
    <section v-if="goalRows.length" class="card p-4 break-inside-avoid">
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-sm font-medium">目标达成</h2>
        <span class="text-xs t-sub">{{ period === 'month' ? '月度目标' : '月度目标按年汇总' }}</span>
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
                background: g.ms > g.target ? 'var(--danger)' : catColor(g.categoryId)
              }"
            />
          </div>
          <div class="text-[11px] t-sub mt-1">{{ g.note }}</div>
        </div>
      </div>
    </section>

    <!-- 复盘摘录 -->
    <section class="card p-4 break-inside-avoid">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-sm font-medium">本期复盘摘录</h2>
        <span class="text-xs t-sub">{{ periodReviews.length }} 条</span>
      </div>
      <template v-if="periodReviews.length">
        <div class="space-y-3">
          <div v-for="r in periodReviews.slice(0, 60)" :key="r.id" class="flex gap-3">
            <span class="text-xs t-sub tabular-nums shrink-0 w-24">{{ fmtDate(r.data.day) }}</span>
            <span class="text-sm whitespace-pre-wrap min-w-0">{{ r.data.text }}</span>
          </div>
        </div>
        <p v-if="periodReviews.length > 60" class="text-xs t-sub mt-2">仅显示最近 60 条</p>
      </template>
      <p v-else class="text-sm t-sub py-3 text-center">本期还没有每日复盘，可在记录页底部用一句话记下。</p>
    </section>

    <p class="text-[11px] t-sub text-center pb-2 print:pb-0">
      数据来自我的时间 · 统计口径与统计页一致（并集去重）· 可「打印 / PDF」或「复制摘要」
    </p>
  </div>
</template>
