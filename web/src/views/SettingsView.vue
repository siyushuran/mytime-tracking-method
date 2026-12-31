<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import CategoryManager from '../components/CategoryManager.vue'
import GoalManager from '../components/GoalManager.vue'
import TagManager from '../components/TagManager.vue'
import ShortcutManager from '../components/ShortcutManager.vue'
import BackupPanel from '../components/BackupPanel.vue'
import { api } from '../api'
import { useAuthStore } from '../stores/auth'
import { useDataStore } from '../stores/data'
import { PRESETS, useThemeStore } from '../stores/theme'
import { useToastStore } from '../stores/toast'

const router = useRouter()
const auth = useAuthStore()
const data = useDataStore()
const theme = useThemeStore()
const toast = useToastStore()

const oldPw = ref('')
const newPw = ref('')
const pwBusy = ref(false)

const lastSyncText = computed(() => {
  if (!data.lastSyncAt) return '尚未同步'
  const d = new Date(data.lastSyncAt)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
})

async function changePassword() {
  if (newPw.value.length < 6) return toast.show('新密码至少 6 位', 'error')
  pwBusy.value = true
  try {
    await api.changePassword(oldPw.value, newPw.value)
    oldPw.value = ''
    newPw.value = ''
    toast.show('密码已修改')
  } catch (e: any) {
    toast.show(e?.message || '修改失败', 'error')
  } finally {
    pwBusy.value = false
  }
}

async function doLogout() {
  // 退出会卸载本地状态。先尝试把未同步的修改推上去，推不上去必须如实告知 ——
  // 旧文案「登录后会重新同步」是错的：未同步的修改只会留在本机，换账号登录就被清掉。
  if (data.dirtyCount > 0) {
    await data.syncNow()
    if (data.dirtyCount > 0) {
      const ok = confirm(
        `还有 ${data.dirtyCount} 条修改没同步到服务器（${data.syncError || '当前无法连接'}）。\n\n` +
          '退出后这些修改只保留在本机：用同一账号重新登录可以继续同步，用其他账号登录会被清除。\n\n确定退出吗？'
      )
      if (!ok) return
    }
  }
  await auth.logout()
  await data.reset()
  router.push('/login')
}

async function manualSync() {
  await data.syncNow()
  if (data.syncError) toast.show(data.syncError, 'error')
  else toast.show('已同步')
}
</script>

<template>
  <div class="max-w-2xl mx-auto px-4 pt-4 pb-safe space-y-4">
    <h1 class="text-lg font-medium">设置</h1>

    <CategoryManager />
    <GoalManager />
    <ShortcutManager />
    <TagManager />
    <BackupPanel />

    <!-- 外观 -->
    <section class="card overflow-hidden">
      <div class="px-4 py-3 border-b" style="border-color: var(--sep)">
        <h2 class="text-sm font-medium">外观</h2>
      </div>
      <div class="p-4 space-y-4">
        <div>
          <div class="text-xs t-sub mb-2" style="letter-spacing: var(--label-ls)">主题款式</div>
          <div class="grid grid-cols-2 gap-2">
            <button
              v-for="p in PRESETS"
              :key="p.id"
              class="theme-card"
              :class="{ on: theme.preset === p.id }"
              :aria-pressed="theme.preset === p.id"
              @click="theme.setPreset(p.id)"
            >
              <div class="flex gap-1">
                <span
                  v-for="c in p.colors"
                  :key="c"
                  class="h-3 flex-1"
                  :style="{ background: c, borderRadius: '3px' }"
                />
              </div>
              <div class="flex items-center justify-between gap-1">
                <span class="text-sm font-medium">{{ p.name }}</span>
                <Icon v-if="theme.preset === p.id" name="check" :size="15" style="color: var(--accent)" />
              </div>
              <div class="text-xs t-sub leading-snug">{{ p.tag }}</div>
            </button>
          </div>
        </div>
        <div>
          <div class="text-xs t-sub mb-2" style="letter-spacing: var(--label-ls)">明暗模式</div>
          <div class="seg w-full">
            <button
              class="flex-1 disabled:opacity-30 disabled:cursor-not-allowed"
              :class="{ on: theme.mode === 'system' && theme.preset !== 'quiet' }"
              :disabled="theme.preset === 'quiet'"
              @click="theme.set('system')"
            >跟随系统</button>
            <button
              class="flex-1 disabled:opacity-30 disabled:cursor-not-allowed"
              :class="{ on: theme.mode === 'light' && theme.preset !== 'quiet' }"
              :disabled="theme.preset === 'quiet'"
              @click="theme.set('light')"
            >浅色</button>
            <button
              class="flex-1 disabled:opacity-30 disabled:cursor-not-allowed"
              :class="{ on: theme.mode === 'dark' || theme.preset === 'quiet' }"
              :disabled="theme.preset === 'quiet'"
              @click="theme.set('dark')"
            >深色</button>
          </div>
          <p v-if="theme.preset === 'quiet'" class="text-xs t-sub mt-2">安静暗色为暗色优先主题，固定使用深色。</p>
        </div>
        <p class="text-xs t-sub">分类颜色保持你的自定义设置，切换主题不会改动记录数据。</p>
      </div>
    </section>

    <!-- 同步与账号 -->
    <section class="card overflow-hidden">
      <div class="px-4 py-3 border-b" style="border-color: var(--sep)">
        <h2 class="text-sm font-medium">同步与账号</h2>
      </div>
      <div class="list-row">
        <Icon name="user" :size="18" class="t-sub" />
        <span class="flex-1 text-sm">{{ auth.user?.username }}</span>
        <button class="btn btn-ghost btn-sm" @click="manualSync">
          <Icon name="refresh" :size="15" /> 立即同步
        </button>
      </div>
      <div class="list-row text-xs t-sub">
        <span class="flex-1">上次同步 {{ lastSyncText }}</span>
        <span v-if="data.dirtyCount">待同步 {{ data.dirtyCount }} 条</span>
      </div>
      <div class="p-4 space-y-2">
        <div class="text-xs t-sub">修改密码</div>
        <input v-model="oldPw" class="input" type="password" placeholder="当前密码" autocomplete="current-password" />
        <input v-model="newPw" class="input" type="password" placeholder="新密码（至少 6 位）" autocomplete="new-password" />
        <button class="btn btn-soft w-full" :disabled="pwBusy" @click="changePassword">更新密码</button>
      </div>
      <div class="px-4 pb-4">
        <button class="btn btn-danger w-full" @click="doLogout">退出登录</button>
      </div>
    </section>

    <p class="text-xs t-sub text-center pb-4">数据存放在你的 NAS 上 · 本地优先，离线可记</p>
  </div>
</template>
