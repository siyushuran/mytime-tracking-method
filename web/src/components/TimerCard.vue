<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import CategoryChips from './CategoryChips.vue'
import { useDataStore } from '../stores/data'
import { useTimerStore } from '../stores/timer'
import { useToastStore } from '../stores/toast'
import { planTimerRanges, type DroppedSegment, type PlannedSegment } from '../utils/record'
import { MIN, fmtDuration, fmtTime } from '../utils/time'

const data = useDataStore()
const timer = useTimerStore()
const toast = useToastStore()

const activity = ref('')
const categoryId = ref('')
/** 停止时的冲突求解结果：需要用户确认才结束计时，取消则保留计时状态。 */
const pending = ref<{ keep: PlannedSegment[]; dropped: DroppedSegment[] } | null>(null)

const currentCat = computed(() => data.categoryMap[timer.state?.categoryId || ''])

function fmtElapsed(ms: number) {
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(h)}:${p(m)}:${p(s)}`
}

function start() {
  const cat = categoryId.value || data.categories[0]?.id
  if (!cat) return toast.show('先到「设置」添加一个分类', 'error')
  timer.start(activity.value.trim(), cat)
  activity.value = ''
}

async function saveAndClose(keep: PlannedSegment[], dropped: DroppedSegment[]) {
  const res = timer.stop()
  if (!res) return
  for (const r of keep) {
    await data.save('record', {
      activity: res.activity,
      categoryId: res.categoryId,
      tagIds: res.tagIds,
      start: r.start,
      end: r.end,
      note: ''
    })
  }
  pending.value = null
  const droppedMs = dropped.reduce((s, d) => s + Math.max(0, d.end - d.start), 0)
  if (droppedMs > 0) {
    toast.show(`已记录 ${keep.length} 段；另有 ${fmtDuration(droppedMs)} 因冲突或不足 1 分钟未记录`, 'error', 6000)
  } else if (keep.length > 1) {
    toast.show(`已记录 ${keep.length} 段（暂停期间的空档不计入）`)
  } else {
    toast.show('已记录')
  }
}

async function stopAndSave() {
  if (pending.value) return
  const peeked = timer.peek()
  if (!peeked) return
  const now = Date.now() + data.serverOffset
  const plan = planTimerRanges(peeked.ranges, { now, records: data.records })
  if (!plan.keep.length) {
    // 没有任何可保存片段：保留计时状态，并说明原因（不静默丢时间）
    const reason = plan.dropped[0]?.reason || '没有可记录的时段'
    toast.show(`未记录：${reason}。请调整已有记录或继续计时后再结束`, 'error', 6000)
    return
  }
  if (plan.needsConfirm) {
    // 有片段被截短/丢弃：先让用户看到将保存什么，确认才结束计时
    pending.value = { keep: plan.keep, dropped: plan.dropped }
    return
  }
  await saveAndClose(plan.keep, plan.dropped)
}

function cancelPending() {
  pending.value = null
}


function discard() {
  if (!confirm('丢弃这次计时？')) return
  timer.discard()
}
</script>

<template>
  <section class="card p-4">
    <template v-if="!timer.active">
      <div class="flex items-center gap-2">
        <input v-model="activity" class="input" placeholder="正在做什么？（选填，实时计时）" @keyup.enter="start" />
        <span class="shrink-0 text-base font-semibold tabular-nums px-1" style="font-variant-numeric: tabular-nums">
          {{ fmtElapsed(timer.elapsed) }}
        </span>
        <button class="btn btn-primary shrink-0 px-4" @click="start"><Icon name="play" :size="18" /> 开始</button>
      </div>
      <CategoryChips v-model="categoryId" class="mt-3" />
    </template>

    <template v-else>
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span
              class="w-2.5 h-2.5 rounded-full shrink-0"
              :style="{ background: currentCat?.data.color || 'var(--sub)' }"
            />
            <span class="text-sm truncate">{{ timer.state?.activity || currentCat?.data.name || '未命名' }}</span>
          </div>
          <div class="text-xs t-sub mt-0.5">
            {{ currentCat?.data.name || '未分类' }} · {{ fmtTime(timer.originAt || Date.now()) }} 起
          </div>
        </div>
        <div class="text-2xl font-medium tabular-nums shrink-0" style="font-variant-numeric: tabular-nums">
          {{ fmtElapsed(timer.elapsed) }}
        </div>
      </div>
      <div v-if="pending" class="mt-3 p-3 rounded-2xl space-y-2" style="background: var(--fill)">
        <div class="text-xs font-medium" style="color: var(--danger)">计时区间与已有记录冲突，将只记录以下片段</div>
        <div v-for="(r, i) in pending.keep" :key="`k${i}`" class="text-xs t-sub">
          {{ fmtTime(r.start) }}–{{ fmtTime(r.end) }}（{{ fmtDuration(r.end - r.start) }}）
          <span v-if="r.trimmed">· 已截短</span>
        </div>
        <div v-for="(r, i) in pending.dropped" :key="`d${i}`" class="text-xs" style="color: var(--danger)">
          {{ fmtTime(r.start) }}–{{ fmtTime(r.end) }} 不记录：{{ r.reason }}
        </div>
        <div class="flex gap-2 pt-1">
          <button class="btn btn-primary btn-sm flex-1" @click="saveAndClose(pending.keep, pending.dropped)">
            确认记录 {{ pending.keep.length }} 段
          </button>
          <button class="btn btn-ghost btn-sm flex-1" @click="cancelPending">取消（继续计时）</button>
        </div>
      </div>
      <div v-else class="flex gap-2 mt-3">
        <button v-if="timer.state?.running" class="btn btn-ghost flex-1" @click="timer.pause()">
          <Icon name="pause" :size="18" /> 暂停
        </button>
        <button v-else class="btn btn-soft flex-1" @click="timer.resume()"><Icon name="play" :size="18" /> 继续</button>
        <button class="btn btn-primary flex-1" @click="stopAndSave"><Icon name="check" :size="18" /> 结束并记录</button>
        <button class="btn btn-danger px-3" aria-label="丢弃" @click="discard"><Icon name="trash" :size="18" /></button>
      </div>
    </template>
  </section>
</template>
