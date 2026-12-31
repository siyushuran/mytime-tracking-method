export type Kind = 'category' | 'tag' | 'record' | 'shortcut' | 'goal' | 'note'

export interface Category {
  name: string
  color: string
  order?: number
}

export interface Tag {
  name: string
}

/** 每日一句复盘（kind = note）：按本地自然日绑定一条。 */
export interface DailyReview {
  day: number
  text: string
}

export type GoalPeriod = 'day' | 'week' | 'month'

/** 分类时长目标：某个分类在一个自然日/周/月内希望投入的分钟数。 */
export interface Goal {
  categoryId: string
  period: GoalPeriod
  minutes: number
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
  /** 模板默认标签（可选） */
  tagIds?: string[]
  /** 模板默认备注（可选） */
  note?: string
  /**
   * 模板默认时长（分钟，可选）。
   * 设置后快捷按钮按该时长记录（不补满整个空白）；未设置时沿用「顺延补满到当前时刻」。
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
export type GoalEntity = Entity<Goal>
export type ReviewEntity = Entity<DailyReview>

export interface SyncResponse {
  rev: number
  accepted: number
  rejected: number
  /** 服务端判定非法而丢弃的记录 id（不写库、不参与 LWW） */
  invalid?: string[]
  /** 全部被丢弃条目的 `kind:id`；旧服务端可能不返回，此时回退到 invalid */
  invalidKeys?: string[]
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
