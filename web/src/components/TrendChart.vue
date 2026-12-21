<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChart, chartText } from '../utils/useChart'
import { useDataStore } from '../stores/data'
import { useThemeStore } from '../stores/theme'
import type { DayPoint } from '../utils/stats'
import { MIN, fmtDuration } from '../utils/time'

const props = defineProps<{ points: DayPoint[]; categoryId?: string | null }>()

const data = useDataStore()
const theme = useThemeStore()
const el = ref<HTMLElement | null>(null)

const catIds = computed(() => {
  const set = new Set<string>()
  for (const p of props.points) for (const k of Object.keys(p.byCat)) set.add(k)
  return [...set]
})

const labels = computed(() =>
  props.points.map((p) => {
    const d = new Date(p.day)
    return `${d.getMonth() + 1}/${d.getDate()}`
  })
)

const option = computed(() => {
  const t = chartText()
  const single = props.categoryId || null
  const series = single
    ? [
        {
          name: data.categoryMap[single]?.data.name || '未分类',
          type: 'line',
          smooth: true,
          symbolSize: 6,
          lineStyle: { width: 2.5, color: data.categoryMap[single]?.data.color || t.sub },
          itemStyle: { color: data.categoryMap[single]?.data.color || t.sub },
          areaStyle: { opacity: 0.12, color: data.categoryMap[single]?.data.color || t.sub },
          data: props.points.map((p) => Math.round((p.byCat[single] || 0) / MIN))
        }
      ]
    : catIds.value.map((id) => ({
        name: data.categoryMap[id]?.data.name || '未分类',
        type: 'bar',
        stack: 'total',
        barMaxWidth: 22,
        itemStyle: { color: data.categoryMap[id]?.data.color || t.sub, borderRadius: [0, 0, 0, 0] },
        data: props.points.map((p) => Math.round((p.byCat[id] || 0) / MIN))
      }))

  return {
    grid: { left: 36, right: 8, top: 12, bottom: 24 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: theme.isDark ? '#2c2c2e' : '#ffffff',
      borderColor: t.sep,
      textStyle: { color: t.text, fontSize: 12 },
      formatter: (ps: any[]) => {
        const head = ps[0]?.axisValueLabel || ''
        const lines = ps
          .filter((p) => p.value > 0)
          .map((p) => `${p.marker}${p.seriesName} ${fmtDuration(p.value * MIN)}`)
        return [head, ...lines].join('<br/>')
      }
    },
    xAxis: {
      type: 'category',
      data: labels.value,
      axisLine: { lineStyle: { color: t.sep } },
      axisLabel: { color: t.sub, fontSize: 11 },
      axisTick: { show: false }
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: t.sep, type: 'dashed' } },
      axisLabel: { color: t.sub, fontSize: 11, formatter: (v: number) => (v >= 60 ? `${v / 60}h` : `${v}m`) }
    },
    series
  }
})

useChart(el, option)
</script>

<template>
  <div ref="el" class="w-full" style="height: 200px" />
</template>
