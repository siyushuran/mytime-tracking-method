<script setup lang="ts">
import { ref } from 'vue'
import Icon from './Icon.vue'
import SheetModal from './SheetModal.vue'
import CategoryChips from './CategoryChips.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import type { Goal, GoalPeriod } from '../types'
import { fmtDuration, MIN } from '../utils/time'

const data = useDataStore()
const toast = useToastStore()

const open = ref(false)
const editId = ref<string | undefined>(undefined)
const categoryId = ref('')
const period = ref<GoalPeriod>('day')
const minutes = ref<number | null>(null)
const error = ref('')

const PERIODS: Array<{ id: GoalPeriod; label: string }> = [
  { id: 'day', label: '每日' },
  { id: 'week', label: '每周' },
  { id: 'month', label: '每月' }
]

function periodLabel(p: GoalPeriod): string {
  return PERIODS.find((x) => x.id === p)?.label || '每日'
}

function openAdd() {
  editId.value = undefined
  categoryId.value = data.categories[0]?.id || ''
  period.value = 'day'
  minutes.value = null
  error.value = ''
  open.value = true
}

function openEdit(g: (typeof data.goals)[number]) {
  editId.value = g.id
  categoryId.value = g.data.categoryId
  period.value = g.data.period
  minutes.value = g.data.minutes
  error.value = ''
  open.value = true
}

async function submit() {
  error.value = ''
  if (!categoryId.value) return (error.value = '选一个分类')
  const m = Number(minutes.value)
  if (!Number.isFinite(m) || m < 1) return (error.value = '目标时长至少 1 分钟')
  const rounded = Math.round(m)
  if (rounded > 24 * 60 * 31) return (error.value = '目标时长过大')
  const dup = data.goals.find(
    (g) =>
      g.id !== editId.value && g.data.categoryId === categoryId.value && g.data.period === period.value
  )
  if (dup) return (error.value = '这个分类在该周期已有目标，直接编辑那一条即可')
  await data.save(
    'goal',
    { categoryId: categoryId.value, period: period.value, minutes: rounded } satisfies Goal,
    editId.value
  )
  toast.show(editId.value ? '已更新目标' : '已添加目标')
  open.value = false
}

async function remove(id: string) {
  if (!confirm('删除这个目标？')) return
  const prev = await data.remove('goal', id)
  toast.show('已删除', 'info', 6000, {
    label: '撤销',
    run: async () => {
      await data.restore(prev)
      toast.show('已恢复目标')
    }
  })
}

function catName(id: string): string {
  return data.categoryMap[id]?.data.name || '已删除分类'
}

function catColor(id: string): string {
  return data.categoryMap[id]?.data.color || 'var(--sub)'
}
</script>

<template>
  <section class="card overflow-hidden">
    <div class="flex items-center justify-between px-4 py-3 border-b" style="border-color: var(--sep)">
      <div>
        <h2 class="text-sm font-medium">时长目标</h2>
        <p class="text-xs t-sub mt-0.5">给分类设定每日 / 每周 / 每月投入目标，统计页会显示进度。</p>
      </div>
      <button class="btn btn-soft btn-sm shrink-0" @click="openAdd"><Icon name="plus" :size="15" /> 添加</button>
    </div>
    <div v-if="data.goals.length">
      <div v-for="g in data.goals" :key="g.id" class="list-row">
        <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: catColor(g.data.categoryId) }" />
        <div class="flex-1 min-w-0">
          <div class="text-sm truncate">{{ catName(g.data.categoryId) }}</div>
          <div class="text-xs t-sub">{{ periodLabel(g.data.period) }} · {{ fmtDuration(g.data.minutes * MIN) }}</div>
        </div>
        <button class="p-2 t-sub" aria-label="编辑" @click="openEdit(g)"><Icon name="edit" :size="17" /></button>
        <button class="p-2" style="color: var(--danger)" aria-label="删除" @click="remove(g.id)">
          <Icon name="trash" :size="17" />
        </button>
      </div>
    </div>
    <p v-else class="text-sm t-sub p-4">还没有目标，比如：工作每日 6 小时、运动每周 180 分钟。</p>

    <SheetModal :open="open" :title="editId ? '编辑目标' : '新目标'" @close="open = false">
      <div class="space-y-4">
        <div>
          <label class="text-xs t-sub">分类</label>
          <CategoryChips v-model="categoryId" class="mt-1" />
        </div>
        <div>
          <label class="text-xs t-sub">周期</label>
          <div class="seg w-full mt-1">
            <button
              v-for="p in PERIODS"
              :key="p.id"
              class="flex-1"
              :class="{ on: period === p.id }"
              type="button"
              @click="period = p.id"
            >
              {{ p.label }}
            </button>
          </div>
        </div>
        <div>
          <label class="text-xs t-sub">目标时长（分钟）</label>
          <input
            v-model.number="minutes"
            class="input mt-1"
            type="number"
            min="1"
            inputmode="numeric"
            placeholder="例如：120"
          />
          <p v-if="minutes && minutes > 0" class="text-xs t-sub mt-1">= {{ fmtDuration(minutes * MIN) }}</p>
        </div>
        <p v-if="error" class="text-sm" style="color: var(--danger)">{{ error }}</p>
        <button class="btn btn-primary w-full" @click="submit">保存</button>
      </div>
    </SheetModal>
  </section>
</template>
