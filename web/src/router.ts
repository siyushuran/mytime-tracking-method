import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from './stores/auth'
import { useDataStore } from './stores/data'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', name: 'record', component: () => import('./views/RecordView.vue') },
    { path: '/stats', name: 'stats', component: () => import('./views/StatsView.vue') },
    { path: '/settings', name: 'settings', component: () => import('./views/SettingsView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ]
})

router.beforeEach(async (to) => {
  const auth = useAuthStore()
  if (!auth.checked) await auth.check()
  if (to.meta.public) return auth.loggedIn ? '/' : true
  if (!auth.loggedIn) return { name: 'login' }
  const data = useDataStore()
  if (!data.ready) {
    await data.init()
    data.startAutoSync()
    void data.syncNow()
  }
  return true
})
