<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChart, chartText } from '../utils/useChart'
import { useDataStore } from '../stores/data'
import { useThemeStore } from '../stores/theme'
import type { Bucket } from '../utils/stats'
import { fmtDuration } from '../utils/time'

const props = defineProps<{ buckets: Bucket[] }>()

const data = useDataStore()
const theme = useThemeStore()
const el = ref<HTMLElement | null>(null)

const option = computed(() => {
  const t = chartText()
  return {
    tooltip: {
      trigger: 'item',
      backgroundColor: theme.isDark ? '#2c2c2e' : '#ffffff',
      borderColor: t.sep,
      textStyle: { color: t.text, fontSize: 12 },
      formatter: (p: any) => `${p.name}<br/>${fmtDuration(p.value)} · ${(p.data.pct * 100).toFixed(1)}%`
    },
    series: [
      {
        type: 'pie',
        radius: ['48%', '78%'],
        center: ['50%', '50%'],
        label: { show: false },
        labelLine: { show: false },
        itemStyle: { borderColor: theme.isDark ? '#1c1c1e' : '#ffffff', borderWidth: 2, borderRadius: 6 },
        emphasis: { scale: false },
        data: props.buckets.map((b) => ({
          name: data.categoryMap[b.key]?.data.name || '未分类',
          value: b.ms,
          pct: b.pct,
          itemStyle: { color: data.categoryMap[b.key]?.data.color || t.sub }
        }))
      }
    ]
  }
})

const total = computed(() => props.buckets.reduce((a, b) => a + b.ms, 0))

useChart(el, option)
</script>

<template>
  <div ref="el" class="w-full" style="height: 200px" />
</template>
