<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from './components/Icon.vue'
import { useAuthStore } from './stores/auth'
import { useDataStore } from './stores/data'
import { useToastStore } from './stores/toast'
import { PRESETS, useThemeStore } from './stores/theme'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const data = useDataStore()
const toast = useToastStore()
const theme = useThemeStore()

const nav = [
  { name: 'record', path: '/', label: '记录', icon: 'clock' },
  { name: 'calendar', path: '/calendar', label: '日历', icon: 'calendar' },
  { name: 'stats', path: '/stats', label: '统计', icon: 'chart' },
  { name: 'card', path: '/card', label: '藏卡', icon: 'card' },
  { name: 'settings', path: '/settings', label: '设置', icon: 'gear' }
]

const showShell = computed(() => auth.loggedIn && route.name !== 'login')
/** 子页高亮回到所属主导航：搜索→记录，月报/年报→统计。 */
const activeNav = computed(() =>
  route.name === 'search' ? 'record' : route.name === 'report' ? 'stats' : route.name
)

const syncText = computed(() => {
  if (data.syncing) return '同步中'
  if (data.dirtyCount > 0) return `${data.dirtyCount} 条待同步`
  if (data.lastSyncAt) return '已同步'
  return '未同步'
})

const syncTone = computed(() => {
  if (data.syncError) return 'var(--danger)'
  if (data.dirtyCount > 0) return 'var(--accent)'
  return 'var(--sub)'
})

function manualSync() {
  void data.syncNow().then(() => {
    if (data.conflicts > 0) toast.show(`有 ${data.conflicts} 条被其他设备的较新版本覆盖`, 'error', 4000)
    else if (data.syncError) toast.show(data.syncError, 'error')
    else toast.show('已同步')
  })
}

onMounted(() => {
  window.addEventListener('mytime:unauthorized', async () => {
    await auth.logout()
    // 只卸载内存状态，不清 IndexedDB：未同步的离线数据必须留着，
    // 同一账号重新登录后继续同步；换账号由 init(uid) 的 ownerUid 校验清库。
    await data.reset()
    toast.show('登录已过期，请重新登录', 'error')
    router.push('/login')
  })
})
</script>

<template>
  <div class="min-h-full flex">
    <!-- 桌面端侧栏 -->
    <aside v-if="showShell" class="hidden md:flex md:w-56 md:flex-col md:shrink-0 p-4 gap-1 print:hidden">
      <div class="px-3 py-4">
        <div class="text-lg font-medium">我的时间</div>
        <div class="text-xs t-sub mt-0.5">{{ auth.user?.username }}</div>
      </div>
      <RouterLink
        v-for="n in nav"
        :key="n.name"
        :to="n.path"
        class="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm transition"
        :style="activeNav === n.name ? 'background: var(--accent-soft); color: var(--accent)' : 'color: var(--text)'"
      >
        <Icon :name="n.icon" :size="18" />
        <span>{{ n.label }}</span>
      </RouterLink>
      <div class="mt-auto px-3 pt-2 space-y-2">
        <div class="flex items-center gap-1.5" aria-label="主题款式">
          <button
            v-for="p in PRESETS"
            :key="p.id"
            :title="`主题：${p.name}`"
            :aria-label="`切换到${p.name}`"
            :aria-pressed="theme.preset === p.id"
            class="w-7 h-7 flex items-center justify-center rounded-lg transition"
            :style="
              theme.preset === p.id
                ? 'background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent)'
                : 'background: var(--fill)'
            "
            @click="theme.setPreset(p.id)"
          >
            <span class="w-3.5 h-3.5 rounded-full" :style="{ background: p.colors[2] }" />
          </button>
          <button
            v-if="theme.preset !== 'quiet'"
            class="ml-auto flex items-center gap-1 text-xs t-sub"
            :title="theme.isDark ? '切换到浅色' : '切换到深色'"
            @click="theme.set(theme.isDark ? 'light' : 'dark')"
          >
            <Icon :name="theme.isDark ? 'sun' : 'moon'" :size="16" />
          </button>
        </div>
        <button class="flex items-center gap-2 text-xs t-sub" @click="manualSync">
          <Icon name="cloud" :size="16" :style="{ color: syncTone }" />
          <span :style="{ color: syncTone }">{{ syncText }}</span>
        </button>
      </div>
    </aside>

    <main class="flex-1 min-w-0">
      <RouterView />
    </main>

    <!-- 移动端底部 Tab -->
    <nav
      v-if="showShell"
      class="md:hidden fixed bottom-0 inset-x-0 z-20 tabbar print:hidden"
    >
      <div class="flex">
        <RouterLink
          v-for="n in nav"
          :key="n.name"
          :to="n.path"
          class="flex-1 flex flex-col items-center justify-center gap-0.5 py-2 text-xs"
          :style="activeNav === n.name ? 'color: var(--accent)' : 'color: var(--sub)'"
        >
          <Icon :name="n.icon" :size="22" />
          <span>{{ n.label }}</span>
        </RouterLink>
      </div>
    </nav>

    <!-- Toast -->
    <div class="fixed inset-x-0 top-4 z-50 flex flex-col items-center gap-2 pointer-events-none px-4 print:hidden">
      <div
        v-for="t in toast.items"
        :key="t.id"
        class="pointer-events-auto flex items-center gap-3 px-4 py-2.5 rounded-full text-sm shadow-lg max-w-md"
        :style="t.type === 'error' ? 'background: var(--danger); color:#fff' : 'background: var(--text); color: var(--bg)'"
      >
        <span>{{ t.text }}</span>
        <button
          v-if="t.action"
          class="shrink-0 font-medium underline underline-offset-2"
          :style="t.type === 'error' ? 'color:#fff' : 'color: var(--bg)'"
          @click="toast.run(t.id)"
        >
          {{ t.action.label }}
        </button>
      </div>
    </div>
  </div>
</template>
