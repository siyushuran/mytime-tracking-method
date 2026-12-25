import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

export type Mode = 'system' | 'light' | 'dark'
export type Preset = 'glass' | 'earth' | 'swiss' | 'quiet'

const MODE_KEY = 'mytime.theme'
const PRESET_KEY = 'mytime.theme.preset'

export const PRESETS: { id: Preset; name: string; tag: string; colors: [string, string, string] }[] = [
  { id: 'glass', name: '液态玻璃', tag: '半透明 · 2026 主流', colors: ['#eef2f8', '#ffffff', '#0066d6'] },
  { id: 'earth', name: '平静大地', tag: '低饱和 · 久用不累', colors: ['#f6f4ef', '#3d6b54', '#c16b4c'] },
  { id: 'swiss', name: '精密单色', tag: '线框 · 等宽数字', colors: ['#fafafa', '#0c0c0e', '#c93a18'] },
  { id: 'quiet', name: '安静暗色', tag: '暗色优先 · 夜间友好', colors: ['#0e1013', '#171a1f', '#6e9bff'] }
]

const BG: Record<Preset, [string, string]> = {
  glass: ['#eef2f8', '#0b1020'],
  earth: ['#f6f4ef', '#171916'],
  swiss: ['#fafafa', '#0b0b0d'],
  quiet: ['#0e1013', '#0e1013']
}

export const useThemeStore = defineStore('theme', () => {
  const mode = ref<Mode>((localStorage.getItem(MODE_KEY) as Mode) || 'system')
  const saved = localStorage.getItem(PRESET_KEY) as Preset | null
  const preset = ref<Preset>(PRESETS.some((p) => p.id === saved) ? saved! : 'glass')
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const systemDark = ref(mq.matches)

  const isDark = computed(
    () => preset.value === 'quiet' || mode.value === 'dark' || (mode.value === 'system' && systemDark.value)
  )

  function apply() {
    document.documentElement.dataset.theme = preset.value
    document.documentElement.classList.toggle('dark', isDark.value)
    const bg = BG[preset.value][isDark.value ? 1 : 0]
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
      m.removeAttribute('media')
      m.setAttribute('content', bg)
    })
  }

  function set(m: Mode) {
    mode.value = m
    localStorage.setItem(MODE_KEY, m)
    apply()
  }

  function setPreset(p: Preset) {
    preset.value = p
    localStorage.setItem(PRESET_KEY, p)
    apply()
  }

  mq.addEventListener('change', () => {
    systemDark.value = mq.matches
    apply()
  })
  apply()

  return { mode, preset, isDark, set, setPreset, apply }
})
