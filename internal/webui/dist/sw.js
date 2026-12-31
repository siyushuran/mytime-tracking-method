/*
 * mytime 离线外壳 Service Worker。
 *
 * 目标：断网时也能打开页面并继续记录（数据本身在 IndexedDB，同步在恢复联网后自动发生）。
 * 策略：
 *   - 导航请求（HTML）：网络优先，成功后刷新缓存的 index.html；断网回退到缓存壳。
 *   - 静态资源（hash 资源、图标、manifest）：缓存优先，未命中再取网络并写入缓存。
 *   - /api/ 一律直连网络，不缓存（鉴权、同步、导出都必须实时）。
 * 部署新版本后旧缓存由 activate 清理；index.html 走网络优先，保证拿到新 hash 引用。
 */
const VERSION = 'mytime-shell-v1'
const SHELL = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png'
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION)
      // 逐个缓存：某个图标缺失不应让整个安装失败。
      await Promise.allSettled(SHELL.map((u) => cache.add(new Request(u, { cache: 'reload' }))))
      await self.skipWaiting()
    })()
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys.filter((k) => k.startsWith('mytime-shell-') && k !== VERSION).map((k) => caches.delete(k))
      )
      await self.clients.claim()
    })()
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req)
          if (fresh && fresh.ok) {
            const cache = await caches.open(VERSION)
            // 统一用 /index.html 作为离线壳的 key：任何 SPA 路由断网都回退到它。
            cache.put('/index.html', fresh.clone()).catch(() => {})
          }
          return fresh
        } catch {
          const cache = await caches.open(VERSION)
          const shell = (await cache.match('/index.html')) || (await cache.match('/'))
          if (shell) return shell
          return new Response('离线，且尚未缓存应用外壳。请联网打开一次后再使用。', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          })
        }
      })()
    )
    return
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(VERSION)
      const hit = await cache.match(req)
      if (hit) return hit
      try {
        const res = await fetch(req)
        if (res && res.ok && res.type === 'basic') {
          cache.put(req, res.clone()).catch(() => {})
        }
        return res
      } catch {
        return new Response('', { status: 504, statusText: 'offline' })
      }
    })()
  )
})
