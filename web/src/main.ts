import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import './style.css'

// 部署新版本后，旧页面懒加载的 chunk 可能已被删除（服务端对资源路径返回 404）。
// Vite 会派发 vite:preloadError：此时刷新一次即可拿到新的 index.html，
// 否则用户停在白屏上，只能手动刷新。
window.addEventListener('vite:preloadError', () => {
  window.location.reload()
})

// 离线外壳：生产构建注册 Service Worker，断网也能打开应用（数据在 IndexedDB，联网后自动同步）。
// 开发环境不注册，避免 SW 缓存干扰热更新。
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // 注册失败不阻断主流程，在线使用不受影响
    })
  })
}

createApp(App).use(createPinia()).use(router).mount('#app')
