import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api, ApiError } from '../api'
import { dirtyEntities, keyOf, loadAll, putEntity, putMany, getMeta, setMeta, clearLocal } from '../db'
import type {
  Category,
  DailyReview,
  Entity,
  Goal,
  GoalPeriod,
  Kind,
  RecordData,
  Shortcut,
  Tag
} from '../types'
import { canonicalRecords, isValidRange, prepareRecord } from '../utils/record'
import { keysToClear, nextStamp } from '../utils/sync'
import { calibrateOffset, fmtDate, fmtDuration, startOfDay, uid } from '../utils/time'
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
  /** 最近一次同步中被服务端丢弃的非记录实体（`kind:id`），用于提示「有数据没能同步」。 */
  const droppedKeys = ref<string[]>([])
  const serverOffset = ref(0) // 生效的时钟偏移；服务端不可信时为 0（改用本机时钟）
  const clockSkew = ref(0) // 服务端与本机的原始偏差，仅用于诊断与提示
  const clockSkewed = ref(false) // 服务端时钟是否被判为不可信
  const ready = ref(false)

  let timer: number | null = null
  let inFlight: Promise<void> | null = null
  /** 后台同步循环只能装一次：登出后重新登录会再次调用 startAutoSync。 */
  let autoSyncStarted = false
  /**
   * 本地状态代数。reset() 递增它，在途同步响应回来后据此丢弃结果 ——
   * 否则登出/切账号之后，旧账号的响应会把数据写回已经清空的本地库。
   */
  let generation = 0

  const now = () => Date.now() + serverOffset.value

  /** 单调时间戳：本地写入必须严格新于已知版本，否则时钟回拨会让删除/编辑被服务端判为旧版本。 */
  function stampFor(key: string): number {
    return nextStamp(now(), entities.value[key]?.updatedAt)
  }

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
          categoryId: str(e.data.categoryId),
          tagIds: Array.isArray(e.data.tagIds)
            ? e.data.tagIds.filter((x: unknown): x is string => typeof x === 'string')
            : [],
          note: str(e.data.note),
          ...(typeof e.data.minutes === 'number' && Number.isFinite(e.data.minutes) && e.data.minutes > 0
            ? { minutes: Math.round(e.data.minutes) }
            : {})
        }
      }))
      .sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0))
  )

  const goals = computed<Entity<Goal>[]>(() =>
    list<Goal>('goal')
      .filter((e) => isPlainData(e.data))
      .map((e) => {
        const p = e.data.period
        const period: GoalPeriod = p === 'week' || p === 'month' ? p : 'day'
        const minutes =
          typeof e.data.minutes === 'number' && Number.isFinite(e.data.minutes) && e.data.minutes > 0
            ? Math.round(e.data.minutes)
            : 0
        return { ...e, data: { categoryId: str(e.data.categoryId), period, minutes } }
      })
      .filter((e) => e.data.categoryId && e.data.minutes > 0)
  )
  /** 每日一句复盘（kind = note）：按本地自然日一条，id 稳定为 review-YYYY-MM-DD。 */
  const reviews = computed<Entity<DailyReview>[]>(() =>
    list<DailyReview>('note')
      .filter((e) => isPlainData(e.data))
      .map((e) => ({
        ...e,
        data: {
          day: typeof e.data.day === 'number' && Number.isFinite(e.data.day) ? e.data.day : NaN,
          text: str(e.data.text)
        }
      }))
      .filter((e) => Number.isFinite(e.data.day) && e.data.text.trim() !== '')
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

  /**
   * 载入本地缓存。
   *
   * uid 用于账号隔离：IndexedDB 是单库，登录另一个账号时必须先清空，
   * 否则旧账号的实体会与新账号的数据 merge（服务端按 user_id 隔离，前端不会）。
   * 同一账号重复登录则保留缓存 —— 未同步的离线数据不能因为重新登录而丢失。
   */
  async function init(uid?: number) {
    const owner = await getMeta<number>('ownerUid')
    if (uid !== undefined && owner !== undefined && owner !== uid) {
      await clearLocal()
    }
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
    if (uid !== undefined) await setMeta('ownerUid', uid)
    ready.value = true
  }

  /**
   * 卸载内存状态（登出 / 登录过期）。
   *
   * **不清空 IndexedDB**：未同步的离线数据必须留着，同一账号重新登录后继续同步。
   * 换账号由 init(uid) 的 ownerUid 校验负责清库。递增 generation 让在途同步响应作废。
   */
  async function reset() {
    generation++
    if (timer) {
      window.clearTimeout(timer)
      timer = null
    }
    entities.value = {}
    lastRev.value = 0
    lastSyncAt.value = 0
    serverOffset.value = 0
    clockSkew.value = 0
    clockSkewed.value = false
    invalidIds.value = []
    droppedKeys.value = []
    ready.value = false
  }

  /** 从头重拉服务端数据，但保留本地未同步的修改。 */
  async function fullResync() {
    lastRev.value = 0
    await setMeta('lastRev', 0)
    await syncNow()
  }

  /**
   * 记录的唯一写入门禁：结构性不变量（有限、end > start、分钟精度）在这里强制。
   * 上下文相关的策略（未来时间、重叠）由 checkRange 在界面层统一判定，
   * 但任何路径都绕不过这一关 —— 计时器入库、拆分、合并、快捷按钮都走 save。
   */
  function gateRecord(d: RecordData): RecordData {
    return prepareRecord(d)
  }

  /** 规范化后的记录（显示、比较、合并都用它）；无效记录返回 undefined。 */
  function record(id: string): Entity<RecordData> | undefined {
    return records.value.find((r) => r.id === id)
  }

  /** 每日复盘的稳定 id：同一天在多端编辑落到同一实体，按 LWW 收敛。 */
  function reviewIdFor(dayTs: number): string {
    return `review-${fmtDate(dayTs)}`
  }

  /** 取某一天的复盘（不存在或已删除返回 undefined）。 */
  function reviewOf(dayTs: number): Entity<DailyReview> | undefined {
    const day = startOfDay(dayTs)
    const id = reviewIdFor(day)
    return (
      reviews.value.find((e) => e.id === id) ||
      reviews.value.find((e) => startOfDay(e.data.day) === day)
    )
  }

  /** 原始记录，仅用于编辑时间异常的条目时回填待修正的值。 */
  function rawRecord(id: string): Entity<RecordData> | undefined {
    return entities.value[keyOf('record', id)] as Entity<RecordData> | undefined
  }

  /** 本地写入（新增或覆盖），标记 dirty 并触发同步。 */
  async function save<T>(kind: Kind, data: T, id?: string): Promise<Entity<T>> {
    const payload = kind === 'record' ? (gateRecord(data as unknown as RecordData) as unknown as T) : data
    const eid = id ?? uid()
    const key = keyOf(kind, eid)
    const e: Entity<T> = {
      key,
      id: eid,
      kind,
      data: payload,
      updatedAt: stampFor(key),
      deleted: false,
      dirty: true
    }
    entities.value[e.key] = e
    await putEntity(e)
    scheduleSync()
    return e
  }

  /**
   * 软删除：保留墓碑以便同步到其他设备。
   * 返回被删实体供调用方做「撤销」；恢复走 restore()，会生成新的 updatedAt 并重新进同步队列。
   */
  async function remove(kind: Kind, id: string): Promise<Entity | undefined> {
    const key = keyOf(kind, id)
    const cur = entities.value[key]
    if (!cur) return undefined
    const e: Entity = { ...cur, deleted: true, updatedAt: stampFor(key), dirty: true }
    entities.value[key] = e
    await putEntity(e)
    scheduleSync()
    return cur
  }

  /** 恢复被删除的实体（撤销删除）。可批量传入多个实体恢复。 */
  async function restore(list: Entity | Entity[] | undefined): Promise<void> {
    const items = Array.isArray(list) ? list : list ? [list] : []
    if (!items.length) return
    const out: Entity[] = []
    for (const src of items) {
      const key = keyOf(src.kind, src.id)
      const e: Entity = { ...src, key, deleted: false, dirty: true, updatedAt: stampFor(key) }
      entities.value[key] = e
      out.push(e)
    }
    await putMany(out)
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
      const gen = generation
      // reset() 之后（登出/切账号）本次同步的所有结果都必须作废：
      // 否则旧账号的响应会写回已清空的本地库，与新账号数据混在一起。
      const stale = () => gen !== generation
      try {
        const pending = await dirtyEntities()
        if (stale()) return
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
        if (stale()) return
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
        // 服务端判定非法的条目：回执必须落到具体 key，否则前端清 dirty 等于静默丢弃。
        // 旧服务端只回传记录 id，这里按 record 兜底。
        const invalidKeys = new Set(
          res.invalidKeys?.length ? res.invalidKeys : (res.invalid || []).map((id) => keyOf('record', id))
        )
        const invalid = res.invalid || []
        if (invalid.length && invalid.join() !== invalidIds.value.join()) {
          toast.show(`${invalid.length} 条记录时间异常，未能同步，请到时间线修正`, 'error', 5000)
        }
        invalidIds.value = invalid
        // 非记录实体（分类/标签/快捷项）被服务端拒绝时同样不能静默：明确告知用户。
        const dropped = [...invalidKeys].filter((k) => !k.startsWith('record:'))
        if (dropped.length && dropped.join() !== droppedKeys.value.join()) {
          toast.show(`${dropped.length} 条分类/标签/快捷项数据格式异常，未能同步（本地已保留）`, 'error', 6000)
        }
        droppedKeys.value = dropped

        await mergeIncoming(res.changes)
        if (stale()) return
        // 清 dirty 的判定收敛在 keysToClear（纯函数，有单测）：
        //   - 服务端既没回传该实体也没判它非法 → 无回执，保留 dirty 等下次重推；
        //   - 同步期间用户又改了同一实体 → 版本已变，保留 dirty，否则新修改永不再推（丢更新）；
        //   - 被判非法 → 清 dirty，避免每轮重推同一个注定被拒的载荷；数据留在本地由界面引导修正。
        const acked = new Set(res.changes.map((c) => keyOf(c.kind, c.id)))
        const toClear = keysToClear(
          pending.map((e) => ({ key: e.key, updatedAt: e.updatedAt })),
          (k) => entities.value[k],
          acked,
          invalidKeys
        )
        const clears: Entity[] = []
        for (const k of toClear) {
          const e = { ...entities.value[k], dirty: false }
          entities.value[k] = e
          clears.push(e)
        }
        if (clears.length) await putMany(clears)
        if (stale()) return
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

  /** 启动后台同步循环：在线事件 / 回到前台 / 定时 30s。重复调用只生效一次。 */
  function startAutoSync() {
    if (autoSyncStarted) return
    autoSyncStarted = true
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
    goals,
    reviews,
    categoryMap,
    tagMap,
    dirtyCount,
    lastRev,
    lastSyncAt,
    syncing,
    syncError,
    conflicts,
    invalidIds,
    droppedKeys,
    serverOffset,
    clockSkew,
    clockSkewed,
    ready,
    record,
    rawRecord,
    reviewIdFor,
    reviewOf,
    init,
    reset,
    fullResync,
    save,
    remove,
    restore,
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
