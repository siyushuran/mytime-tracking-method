<script setup lang="ts">
import { computed } from 'vue'
import { useDataStore } from '../stores/data'

const props = defineProps<{ modelValue: string[] }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string[]): void }>()

const data = useDataStore()
const items = computed(() => data.tags)

function toggle(id: string) {
  const set = new Set(props.modelValue)
  if (set.has(id)) set.delete(id)
  else set.add(id)
  emit('update:modelValue', [...set])
}
</script>

<template>
  <div class="flex gap-2 overflow-x-auto no-scrollbar py-1">
    <button
      v-for="t in items"
      :key="t.id"
      type="button"
      class="chip shrink-0"
      :style="
        props.modelValue.includes(t.id)
          ? 'background: var(--accent); color:#fff'
          : 'background: var(--fill); color: var(--text)'
      "
      @click="toggle(t.id)"
    >
      {{ t.data.name }}
    </button>
    <span v-if="!items.length" class="text-sm t-sub py-2">还没有标签</span>
  </div>
</template>
