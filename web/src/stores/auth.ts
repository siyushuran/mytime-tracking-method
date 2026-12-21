import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api, type Me } from '../api'

const KEY = 'mytime.user'

function loadCached(): Me | null {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as Me) : null
  } catch {
    return null
  }
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<Me | null>(loadCached())
  const checked = ref(false)
  const loggedIn = computed(() => !!user.value)

  function persist() {
    if (user.value) localStorage.setItem(KEY, JSON.stringify(user.value))
    else localStorage.removeItem(KEY)
  }

  async function check() {
    try {
      const res = await api.me()
      user.value = res.authenticated === false ? null : res
    } catch {
      // 网络不可用：沿用本地缓存的登录态，让离线记录可用
      user.value = loadCached()
    } finally {
      persist()
      checked.value = true
    }
  }

  async function login(username: string, password: string) {
    user.value = await api.login(username, password)
    persist()
    checked.value = true
  }

  async function register(username: string, password: string) {
    user.value = await api.register(username, password)
    persist()
    checked.value = true
  }

  async function logout() {
    try {
      await api.logout()
    } catch {
      /* 离线也允许退出 */
    }
    user.value = null
    persist()
  }

  return { user, checked, loggedIn, check, login, register, logout }
})
