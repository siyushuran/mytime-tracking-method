<script setup lang="ts">
import { computed } from 'vue'
import { useDataStore } from '../stores/data'

const props = defineProps<{ modelValue: string; allowEmpty?: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>()

const data = useDataStore()
const items = computed(() => data.categories)

function pick(id: string) {
  emit('update:modelValue', id)
}
</script>

<template>
  <div class="flex gap-2 overflow-x-auto no-scrollbar py-1">
    <button
      v-for="c in items"
      :key="c.id"
      type="button"
      class="chip shrink-0 transition"
      :style="
        props.modelValue === c.id
          ? `background:${c.data.color}; color:#fff`
          : `background: var(--fill); color: var(--text)`
      "
      @click="pick(c.id)"
    >
      <span class="w-2 h-2 rounded-full" :style="{ background: props.modelValue === c.id ? '#fff' : c.data.color }" />
      {{ c.data.name }}
    </button>
    <span v-if="!items.length" class="text-sm t-sub py-2">还没有分类，请先到「设置」添加</span>
  </div>
</template>
