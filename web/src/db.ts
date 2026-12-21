import { openDB, type IDBPDatabase } from 'idb'
import type { Entity, Kind } from './types'

const DB_NAME = 'mytime'
const DB_VERSION = 1

let dbp: Promise<IDBPDatabase> | null = null

export function db(): Promise<IDBPDatabase> {
  if (!dbp) {
    dbp = openDB(DB_NAME, DB_VERSION, {
      upgrade(d) {
        if (!d.objectStoreNames.contains('entities')) {
          const s = d.createObjectStore('entities', { keyPath: 'key' })
          s.createIndex('by_kind', 'kind')
        }
        if (!d.objectStoreNames.contains('meta')) {
          d.createObjectStore('meta')
        }
      }
    })
  }
  return dbp
}

export const keyOf = (kind: Kind, id: string) => `${kind}:${id}`

/**
 * Vue 的响应式对象是 Proxy，IndexedDB 的结构化克隆会直接抛 DataCloneError。
 * 所有写入统一先转成纯对象。
 */
function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

export async function loadAll(): Promise<Entity[]> {
  return (await db()).getAll('entities')
}

export async function putEntity(e: Entity): Promise<void> {
  await (await db()).put('entities', plain(e))
}

export async function putMany(list: Entity[]): Promise<void> {
  const d = await db()
  const tx = d.transaction('entities', 'readwrite')
  for (const e of list) await tx.store.put(plain(e))
  await tx.done
}

/** 待同步实体。注意：IndexedDB 索引不支持布尔键，所以全量读出后在内存里过滤。 */
export async function dirtyEntities(): Promise<Entity[]> {
  const all = (await (await db()).getAll('entities')) as Entity[]
  return all.filter((e) => e.dirty === true)
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db()).get('meta', key)
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await db()).put('meta', value, key)
}

/** 退出登录时清空本地缓存（避免多账号串数据）。 */
export async function clearLocal(): Promise<void> {
  const d = await db()
  await d.clear('entities')
  await d.clear('meta')
}
