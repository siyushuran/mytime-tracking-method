import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from './stores/auth'
import { useDataStore } from './stores/data'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', name: 'record', component: () => import('./views/RecordView.vue') },
    { path: '/calendar', name: 'calendar', component: () => import('./views/CalendarView.vue') },
    { path: '/stats', name: 'stats', component: () => import('./views/StatsView.vue') },
    { path: '/report', name: 'report', component: () => import('./views/ReportView.vue') },
    { path: '/search', name: 'search', component: () => import('./views/SearchView.vue') },
    { path: '/card', name: 'card', component: () => import('./views/CardView.vue') },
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
    // 传 uid：换账号时 init 会清掉旧账号的本地缓存，同账号则保留未同步数据。
    await data.init(auth.user?.id)
    data.startAutoSync()
    void data.syncNow()
  }
  return true
})
