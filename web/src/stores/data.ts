import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api, ApiError } from '../api'
import { dirtyEntities, keyOf, loadAll, putEntity, putMany, getMeta, setMeta, clearLocal } from '../db'
import type { Category, Entity, Kind, RecordData, Shortcut, Tag } from '../types'
import { canonicalRecords, isValidRange, normalizeRange } from '../utils/record'
import { MIN, calibrateOffset, fmtDuration, uid } from '../utils/time'
import { useToastStore } from './toast'

export const useDataStore = defineStore('data', () => {
  const toast = useToastStore()
  const entities = ref<Record<string, Entity>>({})
  const lastRev = ref(0)
  const lastSyncAt = ref(0)
  const syncing = ref(false)
  const syncError = ref('')
  const conflicts = ref(0)
  const invalidIds = ref<string[]>([]) // 最近一次同步中被服务端判定非法的记录 id
  const serverOffset = ref(0) // 生效的时钟偏移；服务端不可信时为 0（改用本机时钟）
  const clockSkew = ref(0) // 服务端与本机的原始偏差，仅用于诊断与提示
  const clockSkewed = ref(false) // 服务端时钟是否被判为不可信
  const ready = ref(false)

  let timer: number | null = null
  let inFlight: Promise<void> | null = null

  const now = () => Date.now() + serverOffset.value

  function list<T>(kind: Kind): Entity<T>[] {
    return Object.values(entities.value).filter((e) => e.kind === kind && !e.deleted) as Entity<T>[]
  }

  /**
   * 实体 data 必须是对象。服务端已拒绝 null/数组/标量，但历史数据与旧版本
   * 同步下来的记录仍可能存在 —— 在读模型一处剔除，避免下游 20 多个
   * `.data.name` / `.data.color` 访问点各自防御。
   */
  function isPlainData(d: unknown): d is Record<string, unknown> {
    return !!d && typeof d === 'object' && !Array.isArray(d)
  }

  const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))

  const categories = computed<Entity<Category>[]>(() =>
    list<Category>('category')
      .filter((e) => isPlainData(e.data))
      .map((e) => ({ ...e, data: { ...e.data, name: str(e.data.name), color: str(e.data.color) } }))
      .sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0) || a.id.localeCompare(b.id))
  )
  const tags = computed<Entity<Tag>[]>(() =>
    list<Tag>('tag')
      .filter((e) => isPlainData(e.data))
      .map((e) => ({ ...e, data: { ...e.data, name: str(e.data.name) } }))
      .sort((a, b) => a.data.name.localeCompare(b.data.name))
  )
  const records = computed<Entity<RecordData>[]>(() => canonicalRecords(list<RecordData>('record')))
  /** 时间异常记录：保留原始值供界面引导修正，不参与任何派生计算。 */
  const invalidRecords = computed<Entity<RecordData>[]>(() =>
    list<RecordData>('record').filter((r) => !isValidRange(r?.data?.start, r?.data?.end))
  )
  const shortcuts = computed<Entity<Shortcut>[]>(() =>
    list<Shortcut>('shortcut')
      .filter((e) => isPlainData(e.data))
      .map((e) => ({
        ...e,
        data: {
          ...e.data,
          label: str(e.data.label),
          activity: str(e.data.activity),
          categoryId: str(e.data.categoryId)
        }
      }))
      .sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0))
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
    // 持久化的 offset 已经过钳制（服务端不可信时为 0），可直接用
    serverOffset.value = (await getMeta<number>('serverOffset')) ?? 0
    clockSkew.value = (await getMeta<number>('clockSkew')) ?? 0
    clockSkewed.value = (await getMeta<boolean>('clockSkewed')) ?? false
    lastSyncAt.value = (await getMeta<number>('lastSyncAt')) ?? 0
    ready.value = true
  }

  async function reset() {
    await clearLocal()
    entities.value = {}
    lastRev.value = 0
    lastSyncAt.value = 0
    serverOffset.value = 0
    clockSkew.value = 0
    clockSkewed.value = false
    ready.value = false
  }

  /**
   * 记录的唯一写入门禁：结构性不变量（有限、end > start、分钟精度）在这里强制。
   * 上下文相关的策略（未来时间、重叠）由 checkRange 在界面层统一判定，
   * 但任何路径都绕不过这一关 —— 计时器入库、拆分、合并、快捷按钮都走 save。
   */
  function gateRecord(d: RecordData): RecordData {
    if (!isValidRange(d?.start, d?.end)) {
      throw new Error('记录起止时间无效：必须填写完整，且结束晚于开始')
    }
    const { start, end } = normalizeRange(d.start, d.end)
    if (end - start < MIN) {
      throw new Error('记录时长不足 1 分钟')
    }
    return { ...d, start, end }
  }

  /** 规范化后的记录（显示、比较、合并都用它）；无效记录返回 undefined。 */
  function record(id: string): Entity<RecordData> | undefined {
    return records.value.find((r) => r.id === id)
  }

  /** 原始记录，仅用于编辑时间异常的条目时回填待修正的值。 */
  function rawRecord(id: string): Entity<RecordData> | undefined {
    return entities.value[keyOf('record', id)] as Entity<RecordData> | undefined
  }

  /** 本地写入（新增或覆盖），标记 dirty 并触发同步。 */
  async function save<T>(kind: Kind, data: T, id?: string): Promise<Entity<T>> {
    const payload = kind === 'record' ? (gateRecord(data as unknown as RecordData) as unknown as T) : data
    const eid = id ?? uid()
    const e: Entity<T> = {
      key: keyOf(kind, eid),
      id: eid,
      kind,
      data: payload,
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
        const t0 = Date.now()
        const res = await api.sync(lastRev.value, changes)
        const t1 = Date.now()
        // 时钟校准：补偿半个往返延迟；偏差超过 5 分钟则不信任服务端，改用本机时钟。
        // 否则 NAS 时钟错一天会让全部补记被 V4 拦死，或把未来时间当成过去。
        const cal = calibrateOffset(res.serverAt, t0, t1)
        const wasSkewed = clockSkewed.value
        serverOffset.value = cal.offset
        clockSkew.value = cal.skew
        clockSkewed.value = cal.skewed
        if (cal.skewed && !wasSkewed) {
          toast.show(
            `服务端时钟与本机相差 ${fmtDuration(Math.abs(cal.skew))}，已改用本机时钟；建议校准 NAS 时间`,
            'error',
            8000
          )
        }
        conflicts.value = res.rejected
        // 服务端判定非法的记录会被清掉 dirty（否则每次同步都重推一遍永远被拒的载荷），
        // 记录本身留在本地由 invalidRecords 呈现为「时间异常」。这里只在集合变化时
        // 提示一次，避免 30s 轮询反复刷屏。
        const invalid = res.invalid || []
        if (invalid.length && invalid.join() !== invalidIds.value.join()) {
          toast.show(`${invalid.length} 条记录时间异常，未能同步，请到时间线修正`, 'error', 5000)
        }
        invalidIds.value = invalid
        await mergeIncoming(res.changes)
        // 已确认写入的清 dirty。服务端判定非法的记录也要清 dirty，
        // 否则每次同步都会重推一遍永远被拒的载荷；记录本身留在本地，
        // 由 invalidRecords 呈现为「时间异常」引导用户修正。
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
        await setMeta('clockSkew', clockSkew.value)
        await setMeta('clockSkewed', clockSkewed.value)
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
    invalidRecords,
    shortcuts,
    categoryMap,
    tagMap,
    dirtyCount,
    lastRev,
    lastSyncAt,
    syncing,
    syncError,
    conflicts,
    invalidIds,
    serverOffset,
    clockSkew,
    clockSkewed,
    ready,
    record,
    rawRecord,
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
