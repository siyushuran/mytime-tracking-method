<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SheetModal from './SheetModal.vue'
import CategoryChips from './CategoryChips.vue'
import TagChips from './TagChips.vue'
import Icon from './Icon.vue'
import { useDataStore } from '../stores/data'
import { useTimerStore } from '../stores/timer'
import { useToastStore } from '../stores/toast'
import type { RecordData } from '../types'
import {
  checkRange,
  resolveConflict,
  type ConflictFix,
  type RangeContext
} from '../utils/record'
import { MIN, floorToMinute, fmtDuration, fromLocalInput, startOfNextDay, toLocalInput } from '../utils/time'

const props = defineProps<{
  open: boolean
  recordId?: string
  draft?: Partial<RecordData>
  hint?: string
  nextRecordId?: string
  /** 目标日期 D 的时间戳。V5 跨天判定必须相对 D24，而不是相对 start 所在日。 */
  dayTs?: number
}>()
const emit = defineEmits<{ (e: 'close'): void }>()

const data = useDataStore()
const timer = useTimerStore()
const toast = useToastStore()

const now = () => Date.now() + data.serverOffset

const activity = ref('')
const categoryId = ref('')
const tagIds = ref<string[]>([])
const start = ref(Date.now() - 30 * MIN)
const end = ref(Date.now())
const note = ref('')
const error = ref('')
const fixes = ref<ConflictFix[]>([])
/** 打开表单时的原始区间，用于判断「冲突是否本来就存在」。 */
const opened = ref<{ start: number; end: number } | null>(null)
const splitOpen = ref(false)
const splitAt = ref('')

const isEdit = computed(() => !!props.recordId)

/**
 * 校验上下文：records 始终是规范化后的，判定与显示同源。
 *
 * 进行中的计时器作为「保留区间」参与重叠判定，右端点取无穷 —— 它会一直跑到停止。
 * 这样编辑**过去**的记录（end <= 计时起点）照常放行，只有会撞上计时的编辑才被拦，
 * 不必为改个分类或备注就先把计时停掉。
 *
 * 例外：打开表单时区间**已经**与计时重叠（计时器在已有记录区间内启动）——
 * 此时必须放行，否则停止计时被 V6 拦、编辑修复也被拦，用户无路可走。
 */
function ctx(): RangeContext {
  const running = timer.peek()
  const alreadyOverlapping =
    !!running && !!opened.value && opened.value.end > running.start
  return {
    now: now(),
    records: data.records,
    selfId: props.recordId,
    reserved:
      running && !alreadyOverlapping
        ? [{ start: running.start, end: Number.MAX_SAFE_INTEGER, label: '进行中的计时' }]
        : undefined
  }
}

const suggestions = computed(() => {
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = data.records.length - 1; i >= 0 && out.length < 12; i--) {
    const a = (data.records[i].data.activity || '').trim()
    if (a && !seen.has(a)) {
      seen.add(a)
      out.push(a)
    }
  }
  return out
})

const duration = computed(() =>
  Number.isFinite(start.value) && Number.isFinite(end.value) ? Math.max(0, end.value - start.value) : 0
)

watch(
  () => [props.open, props.recordId, props.draft] as const,
  ([open]) => {
    if (!open) return
    error.value = ''
    fixes.value = []
    splitOpen.value = false
    if (props.recordId) {
      // 有效记录走规范化视图（显示 == 存储）；时间异常记录回填原始值待修正
      const r = data.record(props.recordId) ?? data.rawRecord(props.recordId)
      if (r) {
        activity.value = r.data.activity || ''
        categoryId.value = r.data.categoryId || ''
        tagIds.value = Array.isArray(r.data.tagIds) ? [...r.data.tagIds] : []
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
    splitAt.value =
      Number.isFinite(start.value) && Number.isFinite(end.value)
        ? toLocalInput(Math.round((start.value + end.value) / 2))
        : ''
    opened.value = Number.isFinite(start.value) && Number.isFinite(end.value)
      ? { start: start.value, end: end.value }
      : null
  },
  { immediate: true }
)

function adjustEnd(deltaMin: number) {
  if (!Number.isFinite(end.value) || !Number.isFinite(start.value)) return
  const next = end.value + deltaMin * MIN
  // 与 V3 同一下限，避免调出一个必然被拦的区间
  end.value = Math.max(next, start.value + MIN)
}

function setEndNow() {
  const t = floorToMinute(now())
  if (Number.isFinite(start.value) && t - start.value >= MIN) end.value = t
}

function payload(): RecordData {
  return {
    activity: activity.value.trim(),
    categoryId: categoryId.value,
    tagIds: [...tagIds.value],
    start: start.value,
    end: end.value,
    note: note.value.trim()
  }
}

function applyFix(f: ConflictFix) {
  start.value = f.start
  end.value = f.end
  fixes.value = []
  error.value = ''
}

/** 统一走 data.save 的写入门禁；门禁拒绝时把原因显示在表单里，不静默失败。 */
async function persist(rec: RecordData, id?: string): Promise<boolean> {
  try {
    await data.save('record', rec, id)
    return true
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
    return false
  }
}

async function submit() {
  error.value = ''
  fixes.value = []
  if (!categoryId.value) return (error.value = '选一个分类')
  const issue = checkRange(start.value, end.value, ctx())
  if (issue) {
    error.value = issue.message
    if (issue.code === 'overlap') fixes.value = resolveConflict(start.value, end.value, issue.with, ctx())
    return
  }
  if (end.value > startOfNextDay(props.dayTs ?? start.value)) {
    if (!confirm('该记录将跨到次日，确认吗？')) return
  }
  if (!(await persist(payload(), props.recordId))) return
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
  if (!Number.isFinite(start.value) || !Number.isFinite(end.value)) {
    error.value = '请填写完整的开始和结束时间'
    return
  }
  const t = fromLocalInput(splitAt.value)
  if (!Number.isFinite(t) || t <= start.value + MIN || t >= end.value - MIN) {
    error.value = '拆分时刻必须落在记录区间内'
    return
  }
  // 拆分点已校验；两段各自的合法性由 data.save 的门禁兜底
  if (!(await persist({ ...payload(), end: t }, props.recordId))) return
  if (!(await persist({ ...payload(), start: t }))) return
  toast.show('已拆分为两条')
  emit('close')
}

/** 与下一条合并：吃掉下一条的区间，本条分类保留。 */
async function mergeNext() {
  if (!props.recordId || !props.nextRecordId) return
  const next = data.record(props.nextRecordId)
  if (!next) return
  const mergedEnd = Math.max(end.value, next.data.end)
  // 合并会拉长区间，可能吞掉后续记录，先过一遍重叠校验
  const issue = checkRange(start.value, mergedEnd, ctx())
  if (issue) return (error.value = issue.message)
  const merged: RecordData = {
    ...payload(),
    end: mergedEnd,
    note: [note.value.trim(), next.data.note?.trim()].filter(Boolean).join(' / ')
  }
  if (!(await persist(merged, props.recordId))) return
  await data.remove('record', props.nextRecordId)
  toast.show('已与下一条合并')
  emit('close')
}
</script>

<template>
  <SheetModal :open="open" :title="isEdit ? '编辑记录' : '补记一条'" @close="emit('close')">
    <div class="space-y-4">
      <div>
        <label class="text-xs t-sub">分类</label>
        <CategoryChips v-model="categoryId" class="mt-1" />
      </div>

      <div>
        <label class="text-xs t-sub">做了什么（可选）</label>
        <input v-model="activity" class="input mt-1" placeholder="选填，例如：写代码 / 吃饭 / 通勤" list="activity-suggest" />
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
        <label class="text-xs t-sub">标签（可选）</label>
        <TagChips v-model="tagIds" class="mt-1" />
      </div>

      <p v-if="!isEdit && hint" class="text-xs t-sub -mb-1">{{ hint }}</p>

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
          <span v-if="duration > 2 * 60 * MIN" class="text-xs t-sub ml-1">
            · 时长较长，{{ isEdit ? '可用「拆分」细分' : '保存后可再编辑拆分' }}
          </span>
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

      <div v-if="fixes.length" class="flex gap-2">
        <button
          v-for="f in fixes"
          :key="f.label"
          type="button"
          class="btn btn-soft btn-sm flex-1 text-xs"
          @click="applyFix(f)"
        >
          {{ f.label }}
        </button>
      </div>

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
