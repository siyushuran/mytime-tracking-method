<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChart, chartText } from '../utils/useChart'
import { useDataStore } from '../stores/data'
import { unionMs } from '../utils/record'
import type { Clip, Gap } from '../utils/stats'
import { fmtDuration, fmtTime } from '../utils/time'

const props = defineProps<{ clips: Clip[]; gaps: Gap[] }>()

const data = useDataStore()
const el = ref<HTMLElement | null>(null)

/**
 * 中心数字用并集，与页头「已记录」「记录率」同源。
 * 旧实现用相加，重叠时中心会比页头多出一截，同一屏两个口径不同的「已记录」。
 * 环形扇区仍按记录逐条画（重叠时段会重复占角度），它表达的是时间分布而非总量。
 */
const total = computed(() => unionMs(props.clips))

const option = computed(() => {
  const t = chartText()
  const slices: any[] = []
  for (const c of props.clips) {
    slices.push({
      name: c.activity.trim() || data.categoryMap[c.categoryId]?.data.name || '未分类',
      value: c.end - c.start,
      itemStyle: { color: data.categoryMap[c.categoryId]?.data.color || t.sub },
      range: `${fmtTime(c.start)} – ${fmtTime(c.end)}`
    })
  }
  for (const g of props.gaps) {
    slices.push({
      name: '未记录',
      value: g.ms,
      itemStyle: { color: t.gap },
      range: `${fmtTime(g.start)} – ${fmtTime(g.end)}`
    })
  }
  return {
    tooltip: {
      trigger: 'item',
      backgroundColor: t.tooltip,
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
        itemStyle: { borderColor: t.border, borderWidth: 2, borderRadius: 4 },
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
