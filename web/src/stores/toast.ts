import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface ToastAction {
  label: string
  run: () => void | Promise<void>
}

export interface Toast {
  id: number
  text: string
  type: 'info' | 'error'
  action?: ToastAction
}

export const useToastStore = defineStore('toast', () => {
  const items = ref<Toast[]>([])
  let seq = 1

  function dismiss(id: number) {
    items.value = items.value.filter((t) => t.id !== id)
  }

  function show(text: string, type: Toast['type'] = 'info', ms = 2400, action?: ToastAction) {
    const id = seq++
    items.value.push({ id, text, type, action })
    window.setTimeout(() => dismiss(id), action ? Math.max(ms, 6000) : ms)
  }

  /** 触发动作并立即关闭该 toast。 */
  async function run(id: number) {
    const t = items.value.find((x) => x.id === id)
    if (!t) return
    dismiss(id)
    try {
      await t.action?.run()
    } catch (err) {
      show(err instanceof Error ? err.message : '操作失败', 'error')
    }
  }

  return { items, show, dismiss, run }
})
