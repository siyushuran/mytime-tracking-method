<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import RecordSheet from '../components/RecordSheet.vue'
import SheetModal from '../components/SheetModal.vue'
import CategoryChips from '../components/CategoryChips.vue'
import TagChips from '../components/TagChips.vue'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import type { RecEntity } from '../types'
import {
  addDays,
  fmtDate,
  fmtDayLabel,
  fmtDuration,
  fmtTime,
  startOfDay,
  startOfNextDay
} from '../utils/time'

type RangeKey = 'all' | '30d' | 'year'

const data = useDataStore()
const toast = useToastStore()
const router = useRouter()

const q = ref('')
const range = ref<RangeKey>('all')
const onlyNote = ref(false)
const catId = ref('')

const sheetOpen = ref(false)
const editId = ref<string>()
const editDayTs = ref<number>()

const now = () => Date.now() + data.serverOffset

const bounds = computed<{ from: number; to: number } | null>(() => {
  if (range.value === 'all') return null
  const today = startOfDay(now())
  if (range.value === '30d') return { from: addDays(today, -29), to: startOfNextDay(today) }
  const yearStart = new Date(new Date(today).getFullYear(), 0, 1).getTime()
  return { from: yearStart, to: startOfNextDay(today) }
})

function catName(id: string): string {
  return data.categoryMap[id]?.data.name || '未分类'
}

function tagNames(ids: string[] | undefined): string[] {
  return (ids || []).map((id) => data.tagMap[id]?.data.name || '').filter(Boolean)
}

/** 记录按开始时刻落在哪一天归属；跨天记录在结果里仍显示完整起止。 */
function recordDay(r: RecEntity): number {
  return startOfDay(r.data.start)
}

const filtered = computed<RecEntity[]>(() => {
  const tokens = q.value.toLowerCase().split(/\s+/).filter(Boolean)
  const b = bounds.value
  const list = data.records.filter((r) => {
    const d = r.data
    if (onlyNote.value && !(d.note || '').trim()) return false
    if (catId.value && d.categoryId !== catId.value) return false
    if (b && !(d.end > b.from && d.start < b.to)) return false
    if (tokens.length) {
      const hay = [d.activity || '', d.note || '', catName(d.categoryId), ...tagNames(d.tagIds)]
        .join(' ')
        .toLowerCase()
      if (!tokens.every((t) => hay.includes(t))) return false
    }
    return true
  })
  return list.sort((a, b2) => b2.data.start - a.data.start || b2.data.end - a.data.end)
})

/** 每日复盘匹配：按日绑定，不受分类筛选影响（复盘没有分类）；选了分类时不展示。 */
const filteredReviews = computed(() => {
  if (catId.value) return []
  const tokens = q.value.toLowerCase().split(/\s+/).filter(Boolean)
  const b = bounds.value
  return data.reviews
    .filter((r) => {
      if (b && !(r.data.day >= b.from && r.data.day < b.to)) return false
      if (tokens.length) {
        const text = r.data.text.toLowerCase()
        return tokens.every((t) => text.includes(t))
      }
      return true
    })
    .sort((a, b2) => b2.data.day - a.data.day)
})

const totalMsMatched = computed(() =>
  filtered.value.reduce((sum, r) => sum + (r.data.end - r.data.start), 0)
)

const groups = computed(() => {
  const m = new Map<number, RecEntity[]>()
  for (const r of filtered.value) {
    const day = recordDay(r)
    const arr = m.get(day) || []
    arr.push(r)
    m.set(day, arr)
  }
  return [...m.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([day, items]) => ({
      day,
      items,
      total: items.reduce((s, r) => s + (r.data.end - r.data.start), 0)
    }))
})

function openEdit(r: RecEntity) {
  if (selecting.value) {
    toggleSelect(r.id)
    return
  }
  editId.value = r.id
  editDayTs.value = recordDay(r)
  sheetOpen.value = true
}

// ---------- 批量操作 ----------
const selecting = ref(false)
const selected = ref<Set<string>>(new Set())
const batchCatOpen = ref(false)
const batchTagOpen = ref(false)
const batchCatId = ref('')
const batchTags = ref<string[]>([])

const selectedRecords = computed(() => filtered.value.filter((r) => selected.value.has(r.id)))

function toggleSelect(id: string) {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}

function toggleSelecting() {
  selecting.value = !selecting.value
  selected.value = new Set()
}

function selectAll() {
  selected.value = new Set(filtered.value.map((r) => r.id))
}

function openBatchCat() {
  if (!selectedRecords.value.length) return
  batchCatId.value = data.categories[0]?.id || ''
  batchCatOpen.value = true
}

async function applyBatchCat() {
  if (!batchCatId.value) return
  const list = [...selectedRecords.value]
  for (const r of list) {
    await data.save('record', { ...r.data, categoryId: batchCatId.value }, r.id)
  }
  batchCatOpen.value = false
  selecting.value = false
  selected.value = new Set()
  toast.show(`已将 ${list.length} 条改为「${catName(batchCatId.value)}」`)
}

function openBatchTag() {
  if (!selectedRecords.value.length) return
  batchTags.value = []
  batchTagOpen.value = true
}

async function applyBatchTag() {
  const add = batchTags.value
  if (!add.length) return
  const list = [...selectedRecords.value]
  for (const r of list) {
    const cur = Array.isArray(r.data.tagIds) ? r.data.tagIds : []
    const merged = [...cur, ...add.filter((t) => !cur.includes(t))]
    if (merged.length === cur.length) continue
    await data.save('record', { ...r.data, tagIds: merged }, r.id)
  }
  batchTagOpen.value = false
  selecting.value = false
  selected.value = new Set()
  toast.show(`已为 ${list.length} 条追加标签`)
}

async function batchRemove() {
  const list = [...selectedRecords.value]
  if (!list.length) return
  if (!confirm(`删除选中的 ${list.length} 条记录？`)) return
  const removed: RecEntity[] = []
  for (const r of list) {
    const prev = await data.remove('record', r.id)
    if (prev) removed.push(prev as RecEntity)
  }
  selecting.value = false
  selected.value = new Set()
  toast.show(`已删除 ${removed.length} 条`, 'info', 8000, {
    label: '撤销',
    run: async () => {
      await data.restore(removed)
      toast.show(`已恢复 ${removed.length} 条`)
    }
  })
}

function clearFilters() {
  q.value = ''
  range.value = 'all'
  onlyNote.value = false
  catId.value = ''
}

const hasFilter = computed(
  () => q.value.trim() !== '' || range.value !== 'all' || onlyNote.value || catId.value !== ''
)
</script>

<template>
  <div class="max-w-2xl mx-auto px-4 pt-4 pb-safe space-y-3">
    <header class="flex items-center gap-2">
      <button class="p-2 t-sub" aria-label="返回" @click="router.push('/')">
        <Icon name="left" :size="20" />
      </button>
      <h1 class="text-base font-medium flex-1">查找与复盘</h1>
      <button v-if="hasFilter" class="text-xs t-sub underline underline-offset-2" @click="clearFilters">
        清空筛选
      </button>
    </header>

    <!-- 搜索框 -->
    <div class="card flex items-center gap-2 px-3 py-2">
      <Icon name="search" :size="18" class="t-sub shrink-0" />
      <input
        v-model="q"
        class="flex-1 bg-transparent outline-none text-sm min-w-0"
        style="color: var(--text)"
        placeholder="搜活动、备注、复盘、分类、标签（空格分隔多个词）"
        enterkeyhint="search"
      />
      <button v-if="q" class="p-1 t-sub" aria-label="清除关键词" @click="q = ''">
        <Icon name="x" :size="15" />
      </button>
    </div>

    <!-- 范围 / 类型 / 分类 -->
    <div class="flex flex-wrap items-center gap-2">
      <div class="seg">
        <button :class="{ on: range === 'all' }" @click="range = 'all'">全部</button>
        <button :class="{ on: range === '30d' }" @click="range = '30d'">近 30 天</button>
        <button :class="{ on: range === 'year' }" @click="range = 'year'">今年</button>
      </div>
      <button
        class="chip"
        :style="
          onlyNote
            ? 'background: var(--accent); color:#fff'
            : 'background: var(--fill); color: var(--text)'
        "
        :aria-pressed="onlyNote"
        @click="onlyNote = !onlyNote"
      >
        仅随想
      </button>
      <select v-model="catId" class="input w-auto py-1.5 text-xs" aria-label="按分类筛选">
        <option value="">全部分类</option>
        <option v-for="c in data.categories" :key="c.id" :value="c.id">{{ c.data.name }}</option>
      </select>
    </div>

    <p class="text-xs t-sub flex items-center justify-between gap-2">
      <span>
        共 {{ filtered.length }} 条
        <template v-if="filtered.length"> · 时长合计 {{ fmtDuration(totalMsMatched) }}</template>
        <template v-if="filteredReviews.length"> · {{ filteredReviews.length }} 条复盘</template>
        <span v-if="onlyNote"> · 按备注（随想）筛选</span>
      </span>
      <button
        v-if="filtered.length"
        class="shrink-0 underline underline-offset-2"
        @click="toggleSelecting"
      >
        {{ selecting ? '退出批量' : '批量选择' }}
      </button>
    </p>

    <div v-if="selecting && filtered.length" class="flex items-center gap-3 text-xs">
      <button class="btn btn-ghost btn-sm" @click="selectAll">全选当前结果</button>
      <button v-if="selected.size" class="t-sub underline underline-offset-2" @click="selected = new Set()">
        清空已选
      </button>
    </div>

    <!-- 结果 -->
    <div v-if="!groups.length && !filteredReviews.length" class="card p-8 text-center text-sm t-sub">
      {{ hasFilter ? '没有匹配的记录，换个关键词或放宽筛选试试' : '还没有记录' }}
    </div>

    <section v-for="g in groups" :key="g.day" class="card overflow-hidden">
      <div class="px-4 py-2.5 flex items-center justify-between border-b" style="border-color: var(--sep)">
        <span class="text-xs font-medium">{{ fmtDayLabel(g.day) }}</span>
        <span class="text-xs t-sub tabular-nums">{{ g.items.length }} 条 · {{ fmtDuration(g.total) }}</span>
      </div>
      <button
        v-for="r in g.items"
        :key="r.id"
        class="w-full text-left list-row transition"
        @click="openEdit(r)"
      >
        <span
          v-if="selecting"
          class="w-5 h-5 rounded-full shrink-0 flex items-center justify-center"
          :style="
            selected.has(r.id)
              ? 'background: var(--accent); color:#fff'
              : 'border: 1.5px solid var(--sep)'
          "
        >
          <Icon v-if="selected.has(r.id)" name="check" :size="13" />
        </span>
        <span
          class="w-1 self-stretch rounded-full shrink-0"
          :style="{ background: data.categoryMap[r.data.categoryId]?.data.color || 'var(--sub)' }"
        />
        <div class="w-14 shrink-0 text-xs t-sub tabular-nums">
          <div>{{ fmtTime(r.data.start) }}</div>
          <div>{{ fmtTime(r.data.end) }}</div>
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 text-sm min-w-0">
            <span class="truncate">{{ catName(r.data.categoryId) }}</span>
            <span v-if="r.data.activity" class="text-xs t-sub truncate">{{ r.data.activity }}</span>
          </div>
          <div v-if="tagNames(r.data.tagIds).length" class="flex items-center gap-1 flex-wrap mt-0.5">
            <span
              v-for="t in tagNames(r.data.tagIds)"
              :key="t"
              class="text-[11px] px-1.5 py-0.5 rounded-full"
              style="background: var(--fill); color: var(--sub)"
            >
              {{ t }}
            </span>
          </div>
          <div v-if="r.data.note" class="text-xs t-sub mt-1 line-clamp-3 whitespace-pre-wrap">{{ r.data.note }}</div>
        </div>
        <div class="text-xs t-sub shrink-0 tabular-nums">{{ fmtDuration(r.data.end - r.data.start) }}</div>
      </button>
    </section>

    <!-- 每日复盘结果 -->
    <section v-if="filteredReviews.length" class="card overflow-hidden">
      <div class="px-4 py-2.5 flex items-center justify-between border-b" style="border-color: var(--sep)">
        <span class="text-xs font-medium">每日复盘</span>
        <span class="text-xs t-sub">{{ filteredReviews.length }} 条</span>
      </div>
      <button
        v-for="r in filteredReviews.slice(0, 40)"
        :key="r.id"
        class="w-full text-left list-row transition"
        @click="router.push({ path: '/', query: { day: fmtDate(r.data.day) } })"
      >
        <div class="w-20 shrink-0 text-xs t-sub tabular-nums">{{ fmtDate(r.data.day) }}</div>
        <div class="flex-1 min-w-0 text-sm whitespace-pre-wrap line-clamp-3">{{ r.data.text }}</div>
        <Icon name="right" :size="14" class="t-sub shrink-0" />
      </button>
      <p v-if="filteredReviews.length > 40" class="px-4 py-2 text-xs t-sub">
        仅显示最近 40 条，输入关键词可缩小范围
      </p>
    </section>

    <!-- 批量操作栏 -->
    <div
      v-if="selecting"
      class="fixed bottom-16 md:bottom-4 inset-x-0 z-30 px-4 pointer-events-none"
    >
      <div class="max-w-2xl mx-auto card p-2 flex items-center gap-2 pointer-events-auto shadow-lg">
        <span class="text-xs t-sub px-2 shrink-0">已选 {{ selectedRecords.length }} 条</span>
        <button class="btn btn-ghost btn-sm flex-1" :disabled="!selectedRecords.length" @click="openBatchCat">
          改分类
        </button>
        <button class="btn btn-ghost btn-sm flex-1" :disabled="!selectedRecords.length" @click="openBatchTag">
          加标签
        </button>
        <button class="btn btn-danger btn-sm flex-1" :disabled="!selectedRecords.length" @click="batchRemove">
          删除
        </button>
      </div>
    </div>

    <!-- 批量改分类 -->
    <SheetModal :open="batchCatOpen" title="批量修改分类" @close="batchCatOpen = false">
      <div class="space-y-4">
        <p class="text-xs t-sub">将选中的 {{ selectedRecords.length }} 条记录改为：</p>
        <CategoryChips v-model="batchCatId" />
        <button class="btn btn-primary w-full" :disabled="!batchCatId" @click="applyBatchCat">确认修改</button>
      </div>
    </SheetModal>

    <!-- 批量加标签 -->
    <SheetModal :open="batchTagOpen" title="批量追加标签" @close="batchTagOpen = false">
      <div class="space-y-4">
        <p class="text-xs t-sub">为选中的 {{ selectedRecords.length }} 条记录追加以下标签（不移除已有标签）：</p>
        <TagChips v-model="batchTags" />
        <p v-if="!data.tags.length" class="text-xs t-sub">还没有标签，请先到「设置 → 标签」添加。</p>
        <button class="btn btn-primary w-full" :disabled="!batchTags.length" @click="applyBatchTag">确认追加</button>
      </div>
    </SheetModal>

    <RecordSheet
      :open="sheetOpen"
      :record-id="editId"
      :day-ts="editDayTs"
      @close="sheetOpen = false"
    />
  </div>
</template>
