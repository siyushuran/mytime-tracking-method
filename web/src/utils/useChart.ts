import { onBeforeUnmount, onMounted, watch, type ComputedRef, type Ref } from 'vue'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { useThemeStore } from '../stores/theme'

echarts.use([BarChart, LineChart, PieChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

/** 从当前主题的 CSS 变量读取图表配色，随主题预设与明暗模式实时变化。 */
export function chartText() {
  const theme = useThemeStore()
  void theme.preset
  void theme.isDark
  const cs = getComputedStyle(document.documentElement)
  const get = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback
  return {
    text: get('--text', '#1c1c1e'),
    sub: get('--sub', '#8e8e93'),
    sep: get('--sep', 'rgba(60,60,67,.14)'),
    tooltip: get('--chart-tooltip', '#ffffff'),
    gap: get('--chart-gap', '#e5e5ea'),
    border: get('--chart-border', '#ffffff'),
    accent: get('--accent', '#0a84ff')
  }
}

/** 绑定一个 ECharts 实例：option 变化重绘，容器尺寸变化自适应，主题切换重绘。 */
export function useChart(target: Ref<HTMLElement | null>, option: ComputedRef<any>) {
  let chart: echarts.ECharts | null = null
  let ro: ResizeObserver | null = null
  const theme = useThemeStore()

  function render() {
    if (!target.value) return
    if (!chart) chart = echarts.init(target.value)
    chart.setOption(option.value, true)
  }

  onMounted(() => {
    render()
    if (target.value) {
      ro = new ResizeObserver(() => chart?.resize())
      ro.observe(target.value)
    }
  })
  watch(option, render, { deep: true })
  watch(() => [theme.isDark, theme.preset], () => setTimeout(render, 0))

  onBeforeUnmount(() => {
    ro?.disconnect()
    chart?.dispose()
    chart = null
  })

  return { render }
}
