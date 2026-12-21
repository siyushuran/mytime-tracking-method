<script setup lang="ts">
import { ref } from 'vue'
import Icon from './Icon.vue'
import SheetModal from './SheetModal.vue'
import CategoryChips from './CategoryChips.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'

const data = useDataStore()
const toast = useToastStore()

const open = ref(false)
const editId = ref<string | undefined>(undefined)
const label = ref('')
const activity = ref('')
const categoryId = ref('')
const error = ref('')

function openAdd() {
  editId.value = undefined
  label.value = ''
  activity.value = ''
  categoryId.value = data.categories[0]?.id ?? ''
  error.value = ''
  open.value = true
}

function openEdit(id: string) {
  const s = data.shortcuts.find((x) => x.id === id)
  if (!s) return
  editId.value = id
  label.value = s.data.label
  activity.value = s.data.activity
  categoryId.value = s.data.categoryId
  error.value = ''
  open.value = true
}

async function submit() {
  const l = label.value.trim()
  const a = activity.value.trim()
  if (!l || !a) return (error.value = '按钮名和活动名都要填')
  if (!categoryId.value) return (error.value = '选一个分类')
  const order = editId.value ? data.shortcuts.find((s) => s.id === editId.value)?.data.order : data.shortcuts.length
  await data.save('shortcut', { label: l, activity: a, categoryId: categoryId.value, minutes: 30, order }, editId.value)
  toast.show(editId.value ? '已更新' : '已添加')
  open.value = false
}

async function remove(id: string) {
  if (!confirm('删除这个快捷按钮？')) return
  await data.remove('shortcut', id)
  toast.show('已删除')
}

function catColor(id: string) {
  return data.categoryMap[id]?.data.color || 'var(--sub)'
}
</script>

<template>
  <section class="card overflow-hidden">
    <div class="flex items-center justify-between px-4 py-3 border-b" style="border-color: var(--sep)">
      <div>
        <h2 class="text-sm font-medium">快捷按钮</h2>
        <p class="text-xs t-sub mt-0.5">高频活动一键生成记录，不用重复打字。</p>
      </div>
      <button class="btn btn-soft btn-sm shrink-0" @click="openAdd"><Icon name="plus" :size="15" /> 添加</button>
    </div>
    <div v-if="data.shortcuts.length">
      <div v-for="s in data.shortcuts" :key="s.id" class="list-row">
        <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: catColor(s.data.categoryId) }" />
        <div class="flex-1 min-w-0">
          <div class="text-sm truncate">{{ s.data.label }}</div>
          <div class="text-xs t-sub truncate">{{ s.data.activity }}</div>
        </div>
        <button class="p-2 t-sub" aria-label="编辑" @click="openEdit(s.id)"><Icon name="edit" :size="17" /></button>
        <button class="p-2" style="color: var(--danger)" aria-label="删除" @click="remove(s.id)">
          <Icon name="trash" :size="17" />
        </button>
      </div>
    </div>
    <p v-else class="text-sm t-sub p-4">还没有快捷按钮，比如：吃饭、通勤、写代码。</p>

    <SheetModal :open="open" :title="editId ? '编辑快捷按钮' : '新快捷按钮'" @close="open = false">
      <div class="space-y-4">
        <div>
          <label class="text-xs t-sub">按钮名</label>
          <input v-model="label" class="input mt-1" placeholder="例如：吃饭" />
        </div>
        <div>
          <label class="text-xs t-sub">记录的活动名</label>
          <input v-model="activity" class="input mt-1" placeholder="例如：午饭" />
        </div>
        <div>
          <label class="text-xs t-sub">分类</label>
          <CategoryChips v-model="categoryId" class="mt-1" />
        </div>
        <p v-if="error" class="text-sm" style="color: var(--danger)">{{ error }}</p>
        <button class="btn btn-primary w-full" @click="submit">保存</button>
      </div>
    </SheetModal>
  </section>
</template>
