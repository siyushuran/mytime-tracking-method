<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChart, chartText } from '../utils/useChart'
import { useDataStore } from '../stores/data'
import type { Clip, Gap } from '../utils/stats'
import { fmtDuration, fmtTime } from '../utils/time'
import { useThemeStore } from '../stores/theme'

const props = defineProps<{ clips: Clip[]; gaps: Gap[] }>()

const data = useDataStore()
const theme = useThemeStore()
const el = ref<HTMLElement | null>(null)

const total = computed(() => props.clips.reduce((a, c) => a + (c.end - c.start), 0))

const option = computed(() => {
  const t = chartText()
  const gapColor = theme.isDark ? '#2c2c2e' : '#e5e5ea'
  const slices: any[] = []
  for (const c of props.clips) {
    slices.push({
      name: c.activity || '（未命名）',
      value: c.end - c.start,
      itemStyle: { color: data.categoryMap[c.categoryId]?.data.color || t.sub },
      range: `${fmtTime(c.start)} – ${fmtTime(c.end)}`
    })
  }
  for (const g of props.gaps) {
    slices.push({
      name: '未记录',
      value: g.ms,
      itemStyle: { color: gapColor },
      range: `${fmtTime(g.start)} – ${fmtTime(g.end)}`
    })
  }
  return {
    tooltip: {
      trigger: 'item',
      backgroundColor: theme.isDark ? '#2c2c2e' : '#ffffff',
      borderColor: t.sep,
      textStyle: { color: t.text, fontSize: 12 },
      formatter: (p: any) => `${p.name}<br/>${p.data.range} · ${fmtDuration(p.value)}`
    },
    series: [
      {
        type: 'pie',
        radius: ['62%', '88%'],
        center: ['50%', '50%'],
        startAngle: 90,
        clockwise: true,
        label: { show: false },
        labelLine: { show: false },
        itemStyle: { borderColor: theme.isDark ? '#000' : '#fff', borderWidth: 2, borderRadius: 4 },
        emphasis: { scale: false },
        data: slices
      }
    ]
  }
})

useChart(el, option)
</script>

<template>
  <div class="relative">
    <div ref="el" class="w-full" style="height: 240px" />
    <div class="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
      <div class="text-xs t-sub">已记录</div>
      <div class="text-lg font-medium mt-0.5">{{ fmtDuration(total) }}</div>
    </div>
  </div>
</template>
