import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api, ApiError } from '../api'
import { dirtyEntities, keyOf, loadAll, putEntity, putMany, getMeta, setMeta, clearLocal } from '../db'
import type { Category, Entity, Kind, RecordData, Shortcut, Tag } from '../types'
import { uid } from '../utils/time'

export const useDataStore = defineStore('data', () => {
  const entities = ref<Record<string, Entity>>({})
  const lastRev = ref(0)
  const lastSyncAt = ref(0)
  const syncing = ref(false)
  const syncError = ref('')
  const conflicts = ref(0)
  const serverOffset = ref(0) // 服务端时间 - 本地时间
  const ready = ref(false)

  let timer: number | null = null
  let inFlight: Promise<void> | null = null

  const now = () => Date.now() + serverOffset.value

  function list<T>(kind: Kind): Entity<T>[] {
    return Object.values(entities.value).filter((e) => e.kind === kind && !e.deleted) as Entity<T>[]
  }

  const categories = computed<Entity<Category>[]>(() =>
    list<Category>('category').sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0) || a.id.localeCompare(b.id))
  )
  const tags = computed<Entity<Tag>[]>(() => list<Tag>('tag').sort((a, b) => a.data.name.localeCompare(b.data.name)))
  const records = computed<Entity<RecordData>[]>(() =>
    list<RecordData>('record').sort((a, b) => a.data.start - b.data.start)
  )
  const shortcuts = computed<Entity<Shortcut>[]>(() =>
    list<Shortcut>('shortcut').sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0))
  )

  const categoryMap = computed(() => {
    const m: Record<string, Entity<Category>> = {}
    for (const c of categories.value) m[c.id] = c
    return m
  })
  const tagMap = computed(() => {
    const m: Record<string, Entity<Tag>> = {}
    for (const t of tags.value) m[t.id] = t
    return m
  })
  const dirtyCount = computed(() => Object.values(entities.value).filter((e) => e.dirty).length)

  async function init() {
    const all = await loadAll()
    const map: Record<string, Entity> = {}
    for (const e of all) map[e.key] = e
    entities.value = map
    lastRev.value = (await getMeta<number>('lastRev')) ?? 0
    serverOffset.value = (await getMeta<number>('serverOffset')) ?? 0
    lastSyncAt.value = (await getMeta<number>('lastSyncAt')) ?? 0
    ready.value = true
  }

  async function reset() {
    await clearLocal()
    entities.value = {}
    lastRev.value = 0
    lastSyncAt.value = 0
    serverOffset.value = 0
    ready.value = false
  }

  /** 本地写入（新增或覆盖），标记 dirty 并触发同步。 */
  async function save<T>(kind: Kind, data: T, id?: string): Promise<Entity<T>> {
    const eid = id ?? uid()
    const e: Entity<T> = {
      key: keyOf(kind, eid),
      id: eid,
      kind,
      data,
      updatedAt: now(),
      deleted: false,
      dirty: true
    }
    entities.value[e.key] = e
    await putEntity(e)
    scheduleSync()
    return e
  }

  /** 软删除：保留墓碑以便同步到其他设备。 */
  async function remove(kind: Kind, id: string) {
    const key = keyOf(kind, id)
    const cur = entities.value[key]
    if (!cur) return
    const e: Entity = { ...cur, deleted: true, updatedAt: now(), dirty: true }
    entities.value[key] = e
    await putEntity(e)
    scheduleSync()
  }

  function scheduleSync(delay = 800) {
    if (timer) window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = null
      void syncNow()
    }, delay)
  }

  async function mergeIncoming(changes: SyncChange[]) {
    const toPut: Entity[] = []
    for (const c of changes) {
      const key = keyOf(c.kind, c.id)
      const local = entities.value[key]
      // 本地还有未推送的更新版本时，保留本地
      if (local && local.dirty && local.updatedAt > c.updatedAt) continue
      const e: Entity = {
        key,
        id: c.id,
        kind: c.kind,
        data: c.data,
        updatedAt: c.updatedAt,
        deleted: c.deleted,
        rev: c.rev,
        dirty: false
      }
      if (c.deleted) {
        delete entities.value[key]
      } else {
        entities.value[key] = e
      }
      toPut.push(e)
    }
    if (toPut.length) await putMany(toPut)
  }

  async function syncNow(): Promise<void> {
    if (inFlight) return inFlight
    inFlight = (async () => {
      syncing.value = true
      syncError.value = ''
      try {
        const pending = await dirtyEntities()
        const changes = pending.map((e) => ({
          id: e.id,
          kind: e.kind,
          data: e.data,
          updatedAt: e.updatedAt,
          deleted: !!e.deleted
        }))
        const res = await api.sync(lastRev.value, changes)
        serverOffset.value = res.serverAt - Date.now()
        conflicts.value = res.rejected
        await mergeIncoming(res.changes)
        // 已确认写入的清 dirty
        const acceptedKeys = new Set(pending.map((e) => e.key))
        const clears: Entity[] = []
        for (const k of acceptedKeys) {
          const cur = entities.value[k]
          if (cur && cur.dirty && !res.changes.some((c) => keyOf(c.kind, c.id) === k && c.updatedAt > cur.updatedAt)) {
            const e = { ...cur, dirty: false }
            entities.value[k] = e
            clears.push(e)
          }
        }
        if (clears.length) await putMany(clears)
        lastRev.value = res.rev
        lastSyncAt.value = Date.now()
        await setMeta('lastRev', res.rev)
        await setMeta('serverOffset', serverOffset.value)
        await setMeta('lastSyncAt', lastSyncAt.value)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          syncError.value = '登录已过期'
          window.dispatchEvent(new CustomEvent('mytime:unauthorized'))
        } else {
          syncError.value = err instanceof Error ? err.message : '同步失败'
        }
      } finally {
        syncing.value = false
        inFlight = null
      }
    })()
    return inFlight
  }

  /** 启动后台同步循环：在线事件 / 回到前台 / 定时 30s。 */
  function startAutoSync() {
    window.addEventListener('online', () => void syncNow())
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void syncNow()
    })
    window.setInterval(() => {
      if (navigator.onLine) void syncNow()
    }, 30_000)
  }

  return {
    entities,
    categories,
    tags,
    records,
    shortcuts,
    categoryMap,
    tagMap,
    dirtyCount,
    lastRev,
    lastSyncAt,
    syncing,
    syncError,
    conflicts,
    ready,
    init,
    reset,
    save,
    remove,
    syncNow,
    scheduleSync,
    startAutoSync
  }
})

interface SyncChange {
  id: string
  kind: Kind
  data: any
  updatedAt: number
  deleted: boolean
  rev: number
}
