<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from '../components/Icon.vue'
import TimeCard from '../components/TimeCard.vue'
import { useAuthStore } from '../stores/auth'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import { cardCaption, cardSpec, EDITIONS, fmtCardDuration, fmtNo, nextEdition } from '../utils/card'
import { MIN } from '../utils/time'

const auth = useAuthStore()
const data = useDataStore()
const toast = useToastStore()
const card = ref<InstanceType<typeof TimeCard> | null>(null)

const spec = computed(() => cardSpec(auth.user?.username || '', data.records, data.categoryMap))
const upcoming = computed(() => nextEdition(spec.value.edition))
const progress = computed(() => {
  const u = upcoming.value
  if (!u) return 1
  const cur = EDITIONS[spec.value.edition].minHours * 60 * MIN
  const next = EDITIONS[u.edition].minHours * 60 * MIN
  return Math.max(0, Math.min(1, (spec.value.totalMs - cur) / (next - cur)))
})
const minsLeft = computed(() => {
  const u = upcoming.value
  if (!u) return 0
  return Math.max(0, Math.ceil((u.hoursLeft * 60 * MIN - spec.value.totalMs) / MIN))
})

function save() {
  card.value?.saveImage()
  toast.show('已保存正反合图')
}

async function copy() {
  const text = cardCaption(spec.value)
  try {
    await navigator.clipboard.writeText(text)
    toast.show('文案已复制')
  } catch {
    toast.show('复制失败，请手动选择文本', 'error')
  }
}
</script>

<template>
  <div class="max-w-2xl mx-auto px-4 pt-5 pb-safe space-y-4">
    <header class="flex items-baseline justify-between gap-2">
      <div>
        <h1 class="text-lg font-medium">时间藏卡</h1>
        <p class="text-xs t-sub mt-0.5">把攒下的时间，压成一张自己的卡</p>
      </div>
      <span class="text-xs t-sub tabular-nums">{{ fmtNo(spec.no) }}</span>
    </header>

    <TimeCard ref="card" :spec="spec" />

    <section class="card p-4 space-y-4">
      <div class="grid grid-cols-3 gap-2 text-center">
        <div>
          <div class="text-xs t-sub">累计记录</div>
          <div class="text-sm font-medium mt-1 tabular-nums">{{ fmtCardDuration(spec.totalMs) }}</div>
        </div>
        <div>
          <div class="text-xs t-sub">记录条数</div>
          <div class="text-sm font-medium mt-1 tabular-nums">{{ spec.count }}</div>
        </div>
        <div>
          <div class="text-xs t-sub">覆盖天数</div>
          <div class="text-sm font-medium mt-1 tabular-nums">{{ spec.days }}</div>
        </div>
      </div>

      <div>
        <div class="flex items-center justify-between text-xs mb-1.5">
          <span class="font-medium">{{ EDITIONS[spec.edition].label }} · {{ spec.role }}</span>
          <span v-if="upcoming" class="t-sub">再记 {{ fmtCardDuration(minsLeft * MIN) }}升为{{ EDITIONS[upcoming.edition].label }}</span>
          <span v-else class="t-sub">已达最高档</span>
        </div>
        <div class="h-1.5 rounded-full overflow-hidden" style="background: var(--fill)">
          <div class="h-full rounded-full" :style="{ width: `${progress * 100}%`, background: 'var(--accent)' }" />
        </div>
      </div>

      <div class="flex gap-2">
        <button class="btn btn-primary flex-1 text-sm" @click="save">
          <Icon name="download" :size="16" />
          保存图片
        </button>
        <button class="btn btn-ghost flex-1 text-sm" @click="copy">
          <Icon name="edit" :size="16" />
          复制文案
        </button>
      </div>
    </section>

    <p class="text-xs t-sub leading-relaxed px-1">
      点击卡面翻面，鼠标移动可看金属光泽。沙漏中的沙随累计时长增减，雕刻纹路由用户名生成，每张唯一。
      档位：{{ EDITIONS.silver.minHours }}h 雪银 · {{ EDITIONS.platinum.minHours }}h 月铂 ·
      {{ EDITIONS.gold.minHours }}h 夜金。
    </p>
  </div>
</template>
