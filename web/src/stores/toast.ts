import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface Toast {
  id: number
  text: string
  type: 'info' | 'error'
}

export const useToastStore = defineStore('toast', () => {
  const items = ref<Toast[]>([])
  let seq = 1

  function show(text: string, type: Toast['type'] = 'info', ms = 2400) {
    const id = seq++
    items.value.push({ id, text, type })
    window.setTimeout(() => {
      items.value = items.value.filter((t) => t.id !== id)
    }, ms)
  }

  return { items, show }
})
