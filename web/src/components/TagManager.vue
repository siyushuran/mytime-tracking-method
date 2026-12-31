<script setup lang="ts">
import { ref } from 'vue'
import Icon from './Icon.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'

const data = useDataStore()
const toast = useToastStore()
const name = ref('')

async function add() {
  const n = name.value.trim()
  if (!n) return
  if (data.tags.some((t) => t.data.name === n)) {
    toast.show('已有同名标签', 'error')
    return
  }
  await data.save('tag', { name: n })
  name.value = ''
  toast.show('已添加')
}

async function remove(id: string) {
  if (!confirm('删除这个标签？已打的标签会一并移除。')) return
  // 记录原值，撤销时把标签和记录上的引用一起恢复
  const affected = data.records.filter((r) => r.data.tagIds?.includes(id)).map((r) => ({ ...r }))
  for (const r of affected) {
    await data.save('record', { ...r.data, tagIds: r.data.tagIds.filter((t) => t !== id) }, r.id)
  }
  const prev = await data.remove('tag', id)
  toast.show('已删除', 'info', 6000, {
    label: '撤销',
    run: async () => {
      await data.restore([prev, ...affected].filter(Boolean) as any)
      toast.show('已恢复标签')
    }
  })
}
</script>

<template>
  <section class="card overflow-hidden">
    <div class="px-4 py-3 border-b" style="border-color: var(--sep)">
      <h2 class="text-sm font-medium">标签</h2>
      <p class="text-xs t-sub mt-0.5">给分类做轻量细分，比如「学习」下的「英语」。</p>
    </div>
    <div class="p-4 flex gap-2">
      <input v-model="name" class="input" placeholder="新标签名" @keyup.enter="add" />
      <button class="btn btn-soft shrink-0" @click="add">添加</button>
    </div>
    <div v-if="data.tags.length" class="px-4 pb-4 flex flex-wrap gap-2">
      <span v-for="t in data.tags" :key="t.id" class="chip">
        {{ t.data.name }}
        <button class="t-sub" aria-label="删除" @click="remove(t.id)"><Icon name="x" :size="14" /></button>
      </span>
    </div>
  </section>
</template>
