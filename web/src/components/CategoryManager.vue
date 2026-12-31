<script setup lang="ts">
import { ref } from 'vue'
import Icon from './Icon.vue'
import SheetModal from './SheetModal.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import { PRESET_COLORS } from '../utils/time'

const data = useDataStore()
const toast = useToastStore()

const open = ref(false)
const editId = ref<string | undefined>(undefined)
const name = ref('')
const color = ref(PRESET_COLORS[0])
const error = ref('')

function openAdd() {
  editId.value = undefined
  name.value = ''
  color.value = PRESET_COLORS[data.categories.length % PRESET_COLORS.length]
  error.value = ''
  open.value = true
}

function openEdit(id: string) {
  const c = data.categoryMap[id]
  if (!c) return
  editId.value = id
  name.value = c.data.name
  color.value = c.data.color
  error.value = ''
  open.value = true
}

async function submit() {
  const n = name.value.trim()
  if (!n) return (error.value = '填一个分类名')
  if (data.categories.some((c) => c.data.name === n && c.id !== editId.value)) {
    error.value = '已有同名分类'
    return
  }
  const order = editId.value ? data.categoryMap[editId.value]?.data.order : data.categories.length
  await data.save('category', { name: n, color: color.value, order }, editId.value)
  toast.show(editId.value ? '已更新' : '已添加')
  open.value = false
}

async function remove(id: string) {
  const used = data.records.filter((r) => r.data.categoryId === id).length
  const msg = used
    ? `有 ${used} 条记录属于该分类，删除后这些记录会显示为「未分类」。继续？`
    : '删除这个分类？'
  if (!confirm(msg)) return
  const prev = await data.remove('category', id)
  toast.show('已删除，相关记录显示为「未分类」', 'info', 6000, {
    label: '撤销',
    run: async () => {
      await data.restore(prev)
      toast.show('已恢复分类')
    }
  })
}
</script>

<template>
  <section class="card overflow-hidden">
    <div class="flex items-center justify-between px-4 py-3 border-b" style="border-color: var(--sep)">
      <h2 class="text-sm font-medium">分类</h2>
      <button class="btn btn-soft btn-sm" @click="openAdd"><Icon name="plus" :size="15" /> 添加</button>
    </div>
    <div v-if="data.categories.length">
      <div v-for="c in data.categories" :key="c.id" class="list-row">
        <span class="w-3 h-3 rounded-full shrink-0" :style="{ background: c.data.color }" />
        <span class="flex-1 text-sm truncate">{{ c.data.name }}</span>
        <button class="p-2 t-sub" aria-label="编辑" @click="openEdit(c.id)"><Icon name="edit" :size="17" /></button>
        <button class="p-2" style="color: var(--danger)" aria-label="删除" @click="remove(c.id)">
          <Icon name="trash" :size="17" />
        </button>
      </div>
    </div>
    <p v-else class="text-sm t-sub p-4">还没有分类，先加几个：工作、学习、运动、休息…</p>

    <SheetModal :open="open" :title="editId ? '编辑分类' : '新分类'" @close="open = false">
      <div class="space-y-4">
        <div>
          <label class="text-xs t-sub">名称</label>
          <input v-model="name" class="input mt-1" placeholder="例如：学习" @keyup.enter="submit" />
        </div>
        <div>
          <label class="text-xs t-sub">颜色</label>
          <div class="flex flex-wrap gap-2 mt-2">
            <button
              v-for="c in PRESET_COLORS"
              :key="c"
              type="button"
              class="w-9 h-9 rounded-full transition"
              :style="{ background: c, outline: color === c ? `3px solid var(--text)` : 'none', outlineOffset: '2px' }"
              @click="color = c"
            />
            <input type="color" v-model="color" class="w-9 h-9 rounded-full border-0 bg-transparent" />
          </div>
        </div>
        <p v-if="error" class="text-sm" style="color: var(--danger)">{{ error }}</p>
        <button class="btn btn-primary w-full" @click="submit">保存</button>
      </div>
    </SheetModal>
  </section>
</template>
