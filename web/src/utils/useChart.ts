import { onBeforeUnmount, onMounted, watch, type ComputedRef, type Ref } from 'vue'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { useThemeStore } from '../stores/theme'

echarts.use([BarChart, LineChart, PieChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

export function chartText() {
  const dark = useThemeStore().isDark
  return {
    text: dark ? '#f5f5f7' : '#1c1c1e',
    sub: '#8e8e93',
    sep: dark ? 'rgba(84,84,88,.55)' : 'rgba(60,60,67,.14)'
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
  watch(() => theme.isDark, () => setTimeout(render, 0))

  onBeforeUnmount(() => {
    ro?.disconnect()
    chart?.dispose()
    chart = null
  })

  return { render }
}
