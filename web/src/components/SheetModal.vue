<script setup lang="ts">
import { watch } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{ open: boolean; title?: string }>()
const emit = defineEmits<{ (e: 'close'): void }>()

watch(
  () => props.open,
  (v) => {
    document.body.style.overflow = v ? 'hidden' : ''
  }
)
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div
        v-if="open"
        class="fixed inset-0 z-40 flex items-end md:items-center justify-center"
        style="background: rgba(0, 0, 0, 0.4)"
        @click.self="emit('close')"
      >
        <Transition name="sheet" appear>
          <div
            class="w-full md:max-w-lg max-h-[92vh] flex flex-col overflow-hidden rounded-t-[20px] md:rounded-[20px]"
            style="background: var(--bg-elev)"
          >
            <div class="flex items-center justify-between px-4 py-3 border-b" style="border-color: var(--sep)">
              <button class="text-sm t-sub px-1 py-1" @click="emit('close')">取消</button>
              <div class="text-sm font-medium">{{ title }}</div>
              <button class="p-1 t-sub" aria-label="关闭" @click="emit('close')"><Icon name="x" :size="20" /></button>
            </div>
            <div class="overflow-y-auto p-4" style="padding-bottom: calc(16px + env(safe-area-inset-bottom))">
              <slot />
            </div>
          </div>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>
