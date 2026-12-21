<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SheetModal from './SheetModal.vue'
import CategoryChips from './CategoryChips.vue'
import TagChips from './TagChips.vue'
import Icon from './Icon.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import type { RecordData } from '../types'
import { MIN, fmtDuration, fromLocalInput, toLocalInput } from '../utils/time'

const props = defineProps<{
  open: boolean
  recordId?: string
  draft?: Partial<RecordData>
  nextRecordId?: string
}>()
const emit = defineEmits<{ (e: 'close'): void }>()

const data = useDataStore()
const toast = useToastStore()

const activity = ref('')
const categoryId = ref('')
const tagIds = ref<string[]>([])
const start = ref(Date.now() - 30 * MIN)
const end = ref(Date.now())
const note = ref('')
const error = ref('')
const splitOpen = ref(false)
const splitAt = ref('')

const isEdit = computed(() => !!props.recordId)

const suggestions = computed(() => {
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = data.records.length - 1; i >= 0 && out.length < 12; i--) {
    const a = data.records[i].data.activity.trim()
    if (a && !seen.has(a)) {
      seen.add(a)
      out.push(a)
    }
  }
  return out
})

const duration = computed(() => Math.max(0, end.value - start.value))

watch(
  () => props.open,
  (open) => {
    if (!open) return
    error.value = ''
    splitOpen.value = false
    if (props.recordId) {
      const r = data.entities[`record:${props.recordId}`]
      if (r) {
        activity.value = r.data.activity
        categoryId.value = r.data.categoryId
        tagIds.value = [...(r.data.tagIds || [])]
        start.value = r.data.start
        end.value = r.data.end
        note.value = r.data.note || ''
      }
    } else {
      activity.value = props.draft?.activity ?? ''
      categoryId.value = props.draft?.categoryId ?? data.categories[0]?.id ?? ''
      tagIds.value = [...(props.draft?.tagIds ?? [])]
      start.value = props.draft?.start ?? Date.now() - 30 * MIN
      end.value = props.draft?.end ?? Date.now()
      note.value = props.draft?.note ?? ''
    }
    splitAt.value = toLocalInput(Math.round((start.value + end.value) / 2))
  },
  { immediate: true }
)

function adjustEnd(deltaMin: number) {
  const next = end.value + deltaMin * MIN
  if (next <= start.value + MIN) {
    end.value = start.value + MIN
    return
  }
  end.value = next
}

function setEndNow() {
  const now = Date.now()
  if (now > start.value + MIN) end.value = now
}

function payload(): RecordData {
  return {
    activity: activity.value.trim(),
    categoryId: categoryId.value,
    tagIds: tagIds.value,
    start: start.value,
    end: end.value,
    note: note.value.trim()
  }
}

async function submit() {
  error.value = ''
  if (!activity.value.trim()) return (error.value = '填一下做了什么')
  if (!categoryId.value) return (error.value = '选一个分类')
  if (end.value <= start.value) return (error.value = '结束时间必须晚于开始时间')
  await data.save('record', payload(), props.recordId)
  toast.show(props.recordId ? '已更新' : '已记录')
  emit('close')
}

async function remove() {
  if (!props.recordId) return
  if (!confirm('删除这条记录？')) return
  await data.remove('record', props.recordId)
  toast.show('已删除')
  emit('close')
}

/** 拆分：在指定时刻把记录一分为二，后半段保留同样的活动与分类。 */
async function split() {
  if (!props.recordId) return
  const t = fromLocalInput(splitAt.value)
  if (t <= start.value + MIN || t >= end.value - MIN) {
    error.value = '拆分时刻必须落在记录区间内'
    return
  }
  const first = { ...payload(), end: t }
  const second = { ...payload(), start: t }
  await data.save('record', first, props.recordId)
  await data.save('record', second)
  toast.show('已拆分为两条')
  emit('close')
}

/** 与下一条合并：吃掉下一条的区间，本条分类保留。 */
async function mergeNext() {
  if (!props.recordId || !props.nextRecordId) return
  const next = data.entities[`record:${props.nextRecordId}`]
  if (!next) return
  const merged: RecordData = {
    ...payload(),
    end: Math.max(end.value, next.data.end),
    note: [note.value.trim(), next.data.note?.trim()].filter(Boolean).join(' / ')
  }
  await data.save('record', merged, props.recordId)
  await data.remove('record', props.nextRecordId)
  toast.show('已与下一条合并')
  emit('close')
}
</script>

<template>
  <SheetModal :open="open" :title="isEdit ? '编辑记录' : '补记一条'" @close="emit('close')">
    <div class="space-y-4">
      <div>
        <label class="text-xs t-sub">做了什么</label>
        <input v-model="activity" class="input mt-1" placeholder="例如：写代码 / 吃饭 / 通勤" list="activity-suggest" />
        <datalist id="activity-suggest">
          <option v-for="s in suggestions" :key="s" :value="s" />
        </datalist>
        <div v-if="!isEdit && suggestions.length" class="flex gap-2 overflow-x-auto no-scrollbar mt-2">
          <button
            v-for="s in suggestions.slice(0, 6)"
            :key="s"
            type="button"
            class="chip shrink-0 text-xs"
            @click="activity = s"
          >
            {{ s }}
          </button>
        </div>
      </div>

      <div>
        <label class="text-xs t-sub">分类</label>
        <CategoryChips v-model="categoryId" class="mt-1" />
      </div>

      <div>
        <label class="text-xs t-sub">标签（可选）</label>
        <TagChips v-model="tagIds" class="mt-1" />
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="text-xs t-sub">开始</label>
          <input class="input mt-1" type="datetime-local" :value="toLocalInput(start)" @change="start = fromLocalInput(($event.target as HTMLInputElement).value)" />
        </div>
        <div>
          <label class="text-xs t-sub">结束</label>
          <input class="input mt-1" type="datetime-local" :value="toLocalInput(end)" @change="end = fromLocalInput(($event.target as HTMLInputElement).value)" />
        </div>
      </div>

      <div class="flex items-center justify-between gap-2">
        <div class="text-sm">
          时长 <span class="font-medium">{{ fmtDuration(duration) }}</span>
        </div>
        <div class="flex gap-1.5">
          <button type="button" class="btn btn-ghost btn-sm" @click="adjustEnd(-15)">-15</button>
          <button type="button" class="btn btn-ghost btn-sm" @click="adjustEnd(-5)">-5</button>
          <button type="button" class="btn btn-ghost btn-sm" @click="adjustEnd(5)">+5</button>
          <button type="button" class="btn btn-ghost btn-sm" @click="adjustEnd(15)">+15</button>
          <button type="button" class="btn btn-soft btn-sm" @click="setEndNow">现在</button>
        </div>
      </div>

      <div>
        <label class="text-xs t-sub">备注 / 随想（可选）</label>
        <textarea v-model="note" class="input textarea mt-1" rows="3" placeholder="当下的想法、细节…"></textarea>
      </div>

      <p v-if="error" class="text-sm" style="color: var(--danger)">{{ error }}</p>

      <div v-if="isEdit" class="space-y-2">
        <div class="flex gap-2">
          <button type="button" class="btn btn-ghost flex-1 text-sm" @click="splitOpen = !splitOpen">
            <Icon name="scissors" :size="16" /> 拆分
          </button>
          <button
            type="button"
            class="btn btn-ghost flex-1 text-sm"
            :disabled="!nextRecordId"
            :style="nextRecordId ? '' : 'opacity:.4'"
            @click="mergeNext"
          >
            <Icon name="merge" :size="16" /> 与下一条合并
          </button>
          <button type="button" class="btn btn-danger text-sm" @click="remove"><Icon name="trash" :size="16" /></button>
        </div>
        <div v-if="splitOpen" class="card p-3 flex items-center gap-2">
          <input class="input" type="datetime-local" v-model="splitAt" />
          <button type="button" class="btn btn-primary btn-sm shrink-0" @click="split">确认拆分</button>
        </div>
      </div>

      <button type="button" class="btn btn-primary w-full" @click="submit">
        {{ isEdit ? '保存修改' : '保存记录' }}
      </button>
    </div>
  </SheetModal>
</template>
