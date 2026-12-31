<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { useDataStore } from '../stores/data'
import { useToastStore } from '../stores/toast'
import Icon from '../components/Icon.vue'

const router = useRouter()
const auth = useAuthStore()
const data = useDataStore()
const toast = useToastStore()

const mode = ref<'login' | 'register'>('login')
const username = ref('')
const password = ref('')
const loading = ref(false)
const error = ref('')

async function submit() {
  error.value = ''
  if (username.value.trim().length < 2) return (error.value = '用户名至少 2 个字符')
  if (password.value.length < 6) return (error.value = '密码至少 6 位')
  loading.value = true
  try {
    if (mode.value === 'login') await auth.login(username.value.trim(), password.value)
    else await auth.register(username.value.trim(), password.value)
    // 传 uid：另一个账号登录时清掉旧账号缓存；同一账号重新登录则保留未同步的离线数据。
    await data.init(auth.user?.id)
    data.startAutoSync()
    void data.syncNow()
    router.push('/')
  } catch (e: any) {
    error.value = e?.message || '操作失败'
    if (mode.value === 'register' && String(error.value).includes('关闭')) mode.value = 'login'
  } finally {
    loading.value = false
  }
}

function switchMode(m: 'login' | 'register') {
  mode.value = m
  error.value = ''
}

void toast
</script>

<template>
  <div class="min-h-full flex items-center justify-center p-6">
    <div class="w-full max-w-sm">
      <div class="flex flex-col items-center mb-8">
        <div
          class="w-16 h-16 rounded-2xl flex items-center justify-center mb-3"
          style="background: var(--accent-soft); color: var(--accent)"
        >
          <Icon name="clock" :size="32" />
        </div>
        <h1 class="text-xl font-medium">我的时间</h1>
        <p class="text-sm t-sub mt-1">记录 · 看清 · 数据在自己手里</p>
      </div>

      <div class="card p-5">
        <div class="seg w-full mb-4">
          <button class="flex-1" :class="{ on: mode === 'login' }" @click="switchMode('login')">登录</button>
          <button class="flex-1" :class="{ on: mode === 'register' }" @click="switchMode('register')">注册</button>
        </div>

        <form class="space-y-3" @submit.prevent="submit">
          <input v-model="username" class="input" placeholder="用户名" autocomplete="username" />
          <input
            v-model="password"
            class="input"
            type="password"
            placeholder="密码（至少 6 位）"
            autocomplete="current-password"
          />
          <p v-if="error" class="text-sm" style="color: var(--danger)">{{ error }}</p>
          <button class="btn btn-primary w-full" :disabled="loading">
            {{ loading ? '请稍候…' : mode === 'login' ? '登录' : '创建账号' }}
          </button>
        </form>
        <p class="text-xs t-sub mt-3 leading-relaxed">
          数据保存在你的 NAS 上。首次使用请先注册第一个账号，之后注册会自动关闭。
        </p>
      </div>
    </div>
  </div>
</template>
