<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import SheetModal from './SheetModal.vue'
import CategoryChips from './CategoryChips.vue'
import TagChips from './TagChips.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import type { Shortcut, ShortcutEntity } from '../types'
import { checkRange } from '../utils/record'
import { MIN, addDays, applyTime, fmtDate, fmtDuration, startOfDay } from '../utils/time'

const data = useDataStore()
const toast = useToastStore()

const open = ref(false)
const editId = ref<string | undefined>(undefined)
const label = ref('')
const activity = ref('')
const categoryId = ref('')
const tagIds = ref<string[]>([])
const note = ref('')
const tplMinutes = ref<number | null>(null)
const error = ref('')

// ---------- 批量排期 ----------
const repeatOpen = ref(false)
const repeatOf = ref<Shortcut | null>(null)
const repFrom = ref('')
const repTo = ref('')
const repTime = ref('09:00')
const repMinutes = ref<number | null>(30)
const repWeekdays = ref(false)
const repError = ref('')
const repBusy = ref(false)
const repResult = ref<{ generated: number; skipped: number; notes: string[] } | null>(null)

const now = () => Date.now() + data.serverOffset
const yesterday = () => fmtDate(addDays(startOfDay(now()), -1))

function openAdd() {
  editId.value = undefined
  label.value = ''
  activity.value = ''
  categoryId.value = data.categories[0]?.id ?? ''
  tagIds.value = []
  note.value = ''
  tplMinutes.value = null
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
  tagIds.value = [...(s.data.tagIds ?? [])]
  note.value = s.data.note ?? ''
  tplMinutes.value = s.data.minutes ?? null
  error.value = ''
  open.value = true
}

async function submit() {
  const l = label.value.trim()
  const a = activity.value.trim()
  if (!l || !a) return (error.value = '按钮名和活动名都要填')
  if (!categoryId.value) return (error.value = '选一个分类')
  const m = Number(tplMinutes.value)
  if (tplMinutes.value !== null && tplMinutes.value !== ('' as any) && (!Number.isFinite(m) || m < 1)) {
    return (error.value = '默认时长至少 1 分钟，或留空')
  }
  const order = editId.value ? data.shortcuts.find((s) => s.id === editId.value)?.data.order : data.shortcuts.length
  const payload: Shortcut = {
    label: l,
    activity: a,
    categoryId: categoryId.value,
    order
  }
  if (tagIds.value.length) payload.tagIds = [...tagIds.value]
  if (note.value.trim()) payload.note = note.value.trim()
  if (tplMinutes.value !== null && tplMinutes.value !== ('' as any)) payload.minutes = Math.round(m)
  await data.save('shortcut', payload, editId.value)
  toast.show(editId.value ? '已更新' : '已添加')
  open.value = false
}

async function remove(id: string) {
  if (!confirm('删除这个快捷按钮？')) return
  const prev = await data.remove('shortcut', id)
  toast.show('已删除', 'info', 6000, {
    label: '撤销',
    run: async () => {
      await data.restore(prev)
      toast.show('已恢复')
    }
  })
}

function catColor(id: string) {
  return data.categoryMap[id]?.data.color || 'var(--sub)'
}

function tagNames(ids: string[] | undefined): string[] {
  return (ids || []).map((id) => data.tagMap[id]?.data.name || '').filter(Boolean)
}

function templateSummary(s: Shortcut): string {
  const parts: string[] = [s.activity]
  if (s.minutes) parts.push(`默认 ${fmtDuration(s.minutes * MIN)}`)
  const tn = tagNames(s.tagIds)
  if (tn.length) parts.push(`#${tn.join(' #')}`)
  if (s.note) parts.push('带备注')
  return parts.join(' · ')
}

function parseDay(v: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (!m) return NaN
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return NaN
  return dt.getTime()
}

function openRepeat(s: ShortcutEntity) {
  repeatOf.value = s.data
  const y = yesterday()
  repFrom.value = y
  repTo.value = y
  repTime.value = '09:00'
  repMinutes.value = s.data.minutes ?? 30
  repWeekdays.value = false
  repError.value = ''
  repResult.value = null
  repBusy.value = false
  repeatOpen.value = true
}

/** 按模板在过去日期范围内逐天生成固定时段的记录；冲突/未来日跳过并报告。 */
async function runRepeat() {
  const s = repeatOf.value
  if (!s || repBusy.value) return
  repError.value = ''
  repResult.value = null
  const from = parseDay(repFrom.value)
  const to = parseDay(repTo.value)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return (repError.value = '请填写完整的起止日期')
  if (from > to) return (repError.value = '结束日期不能早于开始日期')
  if (to - from > 366 * 24 * 60 * MIN) return (repError.value = '一次最多生成约一年，请缩小范围')
  if (!/^\d{2}:\d{2}$/.test(repTime.value)) return (repError.value = '请填写开始时间')
  const mins = Number(repMinutes.value)
  if (!Number.isFinite(mins) || mins < 1 || mins > 24 * 60) return (repError.value = '时长需在 1–1440 分钟之间')
  repBusy.value = true
  try {
    let generated = 0
    let skipped = 0
    let futureDays = 0
    const notes: string[] = []
    let day = from
    for (let i = 0; day <= to && i < 370; i++, day = addDays(day, 1)) {
      const wd = new Date(day).getDay()
      if (repWeekdays.value && (wd === 0 || wd === 6)) {
        skipped++
        continue
      }
      const start = applyTime(day, repTime.value)
      const end = start + Math.round(mins) * MIN
      const issue = checkRange(start, end, { now: now(), records: data.records })
      if (issue) {
        skipped++
        if (issue.code === 'future') futureDays++
        else if (notes.length < 3) notes.push(`${fmtDate(day)}：${issue.message}`)
        continue
      }
      await data.save('record', {
        activity: s.activity,
        categoryId: s.categoryId,
        tagIds: [...(s.tagIds ?? [])],
        start,
        end,
        note: s.note ?? ''
      })
      generated++
    }
    if (futureDays > 0) notes.push(`${futureDays} 天尚未到该时段，未生成`)
    repResult.value = { generated, skipped, notes }
    if (generated > 0) toast.show(`已生成 ${generated} 条记录`)
  } finally {
    repBusy.value = false
  }
}

const repSummary = computed(() => {
  const r = repResult.value
  if (!r) return ''
  return `已生成 ${r.generated} 条，跳过 ${r.skipped} 天`
})
</script>

<template>
  <section class="card overflow-hidden">
    <div class="flex items-center justify-between px-4 py-3 border-b" style="border-color: var(--sep)">
      <div>
        <h2 class="text-sm font-medium">快捷按钮 / 模板</h2>
        <p class="text-xs t-sub mt-0.5">高频活动一键生成记录；可设默认时长/标签/备注，也可按日期范围批量排期。</p>
      </div>
      <button class="btn btn-soft btn-sm shrink-0" @click="openAdd"><Icon name="plus" :size="15" /> 添加</button>
    </div>
    <div v-if="data.shortcuts.length">
      <div v-for="s in data.shortcuts" :key="s.id" class="list-row">
        <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: catColor(s.data.categoryId) }" />
        <div class="flex-1 min-w-0">
          <div class="text-sm truncate">{{ s.data.label }}</div>
          <div class="text-xs t-sub truncate">{{ templateSummary(s.data) }}</div>
        </div>
        <button class="text-xs t-sub px-2 py-1" title="按日期范围批量生成" @click="openRepeat(s)">排期</button>
        <button class="p-2 t-sub" aria-label="编辑" @click="openEdit(s.id)"><Icon name="edit" :size="17" /></button>
        <button class="p-2" style="color: var(--danger)" aria-label="删除" @click="remove(s.id)">
          <Icon name="trash" :size="17" />
        </button>
      </div>
    </div>
    <p v-else class="text-sm t-sub p-4">还没有快捷按钮，比如：吃饭、通勤、写代码。</p>

    <!-- 模板编辑 -->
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
        <div>
          <label class="text-xs t-sub">默认时长（分钟，可选）</label>
          <input
            v-model.number="tplMinutes"
            class="input mt-1"
            type="number"
            min="1"
            inputmode="numeric"
            placeholder="留空 = 顺延补满到当前时刻"
          />
          <p class="text-xs t-sub mt-1">填写后点快捷按钮只记录该时长；留空则沿用「补满空白」。</p>
        </div>
        <div>
          <label class="text-xs t-sub">默认标签（可选）</label>
          <TagChips v-model="tagIds" class="mt-1" />
          <p v-if="!data.tags.length" class="text-xs t-sub mt-1">还没有标签，可先到下方标签区添加。</p>
        </div>
        <div>
          <label class="text-xs t-sub">默认备注（可选）</label>
          <textarea v-model="note" class="input textarea mt-1" rows="2" placeholder="例如：午饭后散步"></textarea>
        </div>
        <p v-if="error" class="text-sm" style="color: var(--danger)">{{ error }}</p>
        <button class="btn btn-primary w-full" @click="submit">保存</button>
      </div>
    </SheetModal>

    <!-- 批量排期 -->
    <SheetModal :open="repeatOpen" title="按模板批量排期" @close="repeatOpen = false">
      <div v-if="repeatOf" class="space-y-4">
        <div class="p-3 rounded-2xl text-xs" style="background: var(--fill)">
          <div class="font-medium text-sm">{{ repeatOf.label }} · {{ repeatOf.activity }}</div>
          <div class="t-sub mt-1">{{ templateSummary(repeatOf) }}</div>
          <p class="t-sub mt-1">每天在指定时段生成一条记录；已有记录占用的日期会跳过，不覆盖。</p>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs t-sub">开始日期</label>
            <input v-model="repFrom" class="input mt-1" type="date" />
          </div>
          <div>
            <label class="text-xs t-sub">结束日期</label>
            <input v-model="repTo" class="input mt-1" type="date" />
          </div>
          <div>
            <label class="text-xs t-sub">每天开始时间</label>
            <input v-model="repTime" class="input mt-1" type="time" />
          </div>
          <div>
            <label class="text-xs t-sub">时长（分钟）</label>
            <input v-model.number="repMinutes" class="input mt-1" type="number" min="1" max="1440" />
          </div>
        </div>
        <label class="flex items-center gap-2 text-xs t-sub cursor-pointer">
          <input v-model="repWeekdays" type="checkbox" />
          仅工作日（跳过周六日）
        </label>

        <div v-if="repResult" class="p-3 rounded-2xl text-xs space-y-1" style="background: var(--fill)">
          <div class="font-medium text-sm">{{ repSummary }}</div>
          <div v-for="(n, i) in repResult.notes" :key="i" class="t-sub">{{ n }}</div>
        </div>
        <p v-if="repError" class="text-sm" style="color: var(--danger)">{{ repError }}</p>

        <div class="flex gap-2">
          <button
            v-if="!repResult"
            class="btn btn-primary flex-1"
            :disabled="repBusy"
            @click="runRepeat"
          >
            {{ repBusy ? '生成中…' : '生成记录' }}
          </button>
          <button class="btn btn-ghost flex-1" @click="repeatOpen = false">
            {{ repResult ? '完成' : '取消' }}
          </button>
        </div>
      </div>
    </SheetModal>
  </section>
</template>
