import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

type Mode = 'system' | 'light' | 'dark'
const KEY = 'mytime.theme'

export const useThemeStore = defineStore('theme', () => {
  const mode = ref<Mode>((localStorage.getItem(KEY) as Mode) || 'system')
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const systemDark = ref(mq.matches)

  const isDark = computed(() => mode.value === 'dark' || (mode.value === 'system' && systemDark.value))

  function apply() {
    document.documentElement.classList.toggle('dark', isDark.value)
  }

  function set(m: Mode) {
    mode.value = m
    localStorage.setItem(KEY, m)
    apply()
  }

  mq.addEventListener('change', () => {
    systemDark.value = mq.matches
    apply()
  })
  apply()

  return { mode, isDark, set, apply }
})
