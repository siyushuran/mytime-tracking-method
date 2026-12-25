<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import CategoryChips from './CategoryChips.vue'
import { useDataStore } from '../stores/data'
import { useTimerStore } from '../stores/timer'
import { useToastStore } from '../stores/toast'
import { checkRange } from '../utils/record'
import { fmtTime } from '../utils/time'

const data = useDataStore()
const timer = useTimerStore()
const toast = useToastStore()

const activity = ref('')
const categoryId = ref('')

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

async function stopAndSave() {
  // 先校验再结束计时：区间与别处补记的记录重叠（另一台设备同步下来的）时，
  // 不能既丢计时又写不进库，所以失败要保留计时状态让用户决定。
  const range = timer.peek()
  if (!range) return
  const issue = checkRange(range.start, range.end, {
    now: Date.now() + data.serverOffset,
    records: data.records
  })
  if (issue) {
    toast.show(`未记录：${issue.message}`, 'error', 5000)
    return
  }
  const res = timer.stop()
  if (!res) return
  await data.save('record', {
    activity: res.activity,
    categoryId: res.categoryId,
    tagIds: res.tagIds,
    start: res.start,
    end: res.end,
    note: ''
  })
  toast.show('已记录')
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
            {{ currentCat?.data.name || '未分类' }} · {{ fmtTime(timer.state?.startedAt || Date.now()) }} 起
          </div>
        </div>
        <div class="text-2xl font-medium tabular-nums shrink-0" style="font-variant-numeric: tabular-nums">
          {{ fmtElapsed(timer.elapsed) }}
        </div>
      </div>
      <div class="flex gap-2 mt-3">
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
