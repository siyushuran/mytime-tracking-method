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
  /**
   * @deprecated 决策 A1 之后不再参与计算：默认结束时间统一补满到 min(now, D24)，
   * 快捷项不再用自己的默认时长。保留字段仅为兼容已存数据。
   */
  minutes?: number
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
  /** 服务端判定非法而丢弃的记录 id（不写库、不参与 LWW） */
  invalid?: string[]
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
