export type Kind = 'category' | 'tag' | 'record' | 'shortcut' | 'goal' | 'note'

export interface Category {
  name: string
  color: string
  order?: number
}

export interface Tag {
  name: string
}

export interface RecordData {
  activity: string
  categoryId: string
  tagIds: string[]
  start: number // epoch ms
  end: number // epoch ms
  note?: string
}

export interface Shortcut {
  label: string
  activity: string
  categoryId: string
  minutes: number
  order?: number
}

/** 本地实体：IndexedDB 与内存共用结构。dirty 表示尚未同步到 NAS。 */
export interface Entity<T = any> {
  key: string // `${kind}:${id}`
  id: string
  kind: Kind
  data: T
  updatedAt: number
  deleted: boolean
  rev?: number
  dirty?: boolean
}

export type CatEntity = Entity<Category>
export type TagEntity = Entity<Tag>
export type RecEntity = Entity<RecordData>
export type ShortcutEntity = Entity<Shortcut>

export interface SyncResponse {
  rev: number
  accepted: number
  rejected: number
  changes: Array<{
    id: string
    kind: Kind
    data: any
    updatedAt: number
    deleted: boolean
    rev: number
  }>
  serverAt: number
}

export type Period = 'day' | 'week' | 'month'
