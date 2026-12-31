import type { Entity, RecordData } from '../types'
import { MIN, floorToMinute, fmtTime } from './time'

/**
 * 记录时间的唯一规范型：分钟精度、左闭右开 [start, end)。
 *
 * 「一段时间被某活动占据」这个事实在系统里只能有一种表示。历史上存储用毫秒、
 * 表单显示用分钟、判定又拿存储值去比，于是端点相接的两条记录被判成重叠、
 * 顺延出来的时长不足 1 分钟、冲突修正回填出非法区间。归一化因此收敛成唯一入口：
 * 读（canonicalRecords）、写（data.save）、判（checkRange）都走这里。
 *
 * floor 对「端点相接的链」是封闭的：同一分钟内的两个端点 floor 后仍然相等，
 * 所以顺延链不会因为归一化而裂开；亚分钟的重叠反而会被消解。
 */
export function normalizeRange(start: number, end: number): { start: number; end: number } {
  return { start: floorToMinute(start), end: floorToMinute(end) }
}

/**
 * 结构性不变量：有限时间戳且 end > start。
 * 与上下文（当前时刻、其它记录）无关，任何写入路径都必须满足。
 */
export function isValidRange(start: unknown, end: unknown): boolean {
  return (
    typeof start === 'number' &&
    typeof end === 'number' &&
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    end > start
  )
}

/**
 * 记录写入的结构性闸门（纯函数）：有限、end > start、分钟精度、归一化后 >= 1 分钟。
 *
 * 唯一实现，data.save 强制执行；界面在「会写两条」的操作（拆分）里先用它预检，
 * 避免第一段已落库、第二段才被闸门拒绝而留下截断记录。
 */
export function prepareRecord(d: RecordData): RecordData {
  if (!isValidRange(d?.start, d?.end)) {
    throw new Error('记录起止时间无效：必须填写完整，且结束晚于开始')
  }
  const { start, end } = normalizeRange(d.start, d.end)
  if (end - start < MIN) {
    throw new Error('记录时长不足 1 分钟')
  }
  return { ...d, start, end }
}

/**
 * 规范化后的有效记录，按 start / end / id 稳定排序。
 * 顺延起点、下一条截断、重叠判定、统计 —— 一切派生计算的唯一输入。
 */
export function canonicalRecords(records: Entity<RecordData>[]): Entity<RecordData>[] {
  const out: Entity<RecordData>[] = []
  for (const r of records) {
    const d = r?.data
    if (!d || !isValidRange(d.start, d.end)) continue
    const { start, end } = normalizeRange(d.start, d.end)
    if (end <= start) continue // 归一化后不足 1 分钟
    out.push(d.start === start && d.end === end ? r : { ...r, data: { ...d, start, end } })
  }
  return out.sort(
    (a, b) => a.data.start - b.data.start || a.data.end - b.data.end || a.id.localeCompare(b.id)
  )
}

/** 记录时间的校验结果。message 直接可展示。 */
export type RangeIssue =
  | { code: 'incomplete'; message: string }
  | { code: 'too-short'; message: string }
  | { code: 'future'; message: string }
  | { code: 'overlap'; message: string; with: Entity<RecordData> }

export interface RangeContext {
  /** 校准后的当前时刻 */
  now: number
  /** canonicalRecords 的输出 */
  records: Entity<RecordData>[]
  /** 编辑态排除自身 */
  selfId?: string
  /** 额外排除的记录 id（合并下一条时排除被吞掉的那条） */
  excludeIds?: string[]
  /** 进行中的计时器等动态占用区间，与已有记录同等参与重叠判定。 */
  reserved?: ReservedRange[]
}

/**
 * 动态占用的区间。end 允许非有限值 —— 计时器会一直跑到停止，
 * 所以它占的是「从起点到无穷」，而不是一个固定区间。
 */
export interface ReservedRange {
  start: number
  end: number
  label: string
}

/** 把保留区间包装成伪实体，让冲突提示与修正候选复用同一套逻辑。 */
function reservedEntity(v: ReservedRange): Entity<RecordData> {
  return {
    key: `reserved:${v.label}`,
    id: `reserved:${v.label}`,
    kind: 'record',
    data: { activity: v.label, categoryId: '', tagIds: [], start: v.start, end: v.end, note: '' },
    updatedAt: 0,
    deleted: false
  }
}

/** 左闭右开：端点相接（a.end == b.start）不算冲突。 */
export function findOverlap(
  start: number,
  end: number,
  records: Entity<RecordData>[],
  selfId?: string,
  reserved?: ReservedRange[],
  excludeIds?: string[]
): Entity<RecordData> | null {
  const skip = excludeIds?.length ? new Set(excludeIds) : null
  for (const r of records) {
    if (r.id === selfId) continue
    if (skip?.has(r.id)) continue
    if (start < r.data.end && end > r.data.start) return r
  }
  for (const v of reserved ?? []) {
    if (start < v.end && end > v.start) return reservedEntity(v)
  }
  return null
}

/**
 * V2 / V3 / V4 / V6 的唯一实现。
 * 分类必填（V1）、跨天确认（V5）、计时器占用（V7）属于界面策略，不在这里。
 */
export function checkRange(start: number, end: number, ctx: RangeContext): RangeIssue | null {
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { code: 'incomplete', message: '请填写完整的开始和结束时间' }
  }
  if (end - start < MIN) {
    // 起点之后已经放不下 1 分钟 —— 不是「填错了」，而是时间线尾端没有可补的空间。
    // 这个判断是精确的：start + 1min 仍晚于 now，说明可补区间被当前时刻吃掉了。
    return {
      code: 'too-short',
      message:
        start + MIN > ctx.now
          ? '当前时刻已与时间线尾端重合，请填写结束时间或调整已有记录'
          : '结束时间必须晚于开始时间（至少 1 分钟）'
    }
  }
  if (start >= ctx.now || end > ctx.now) {
    return { code: 'future', message: '不能记录未来的时间' }
  }
  const hit = findOverlap(start, end, ctx.records, ctx.selfId, ctx.reserved, ctx.excludeIds)
  if (hit) {
    // 保留区间（进行中的计时）没有有限的右端点，不能套用「HH:MM–HH:MM」的格式
    const isReserved = hit.id.startsWith('reserved:')
    return {
      code: 'overlap',
      message: isReserved
        ? `与${hit.data.activity}重叠（${fmtTime(hit.data.start)} 起），请先停止计时或把区间缩短到该时刻之前`
        : `与已有记录 ${fmtTime(hit.data.start)}–${fmtTime(hit.data.end)} 重叠`,
      with: hit
    }
  }
  return null
}

export interface ConflictFix {
  label: string
  start: number
  end: number
}

/**
 * 区间并集时长：重叠部分只算一次。
 *
 * 「不重叠」是软偏好（跨设备并发补记必然会产生重叠），而重叠一旦合法，
 * 时长统计就必须对重叠鲁棒 —— 否则「已记录 + 未记录 ≠ 一天」。
 * gapsOf 用 max(cursor, end) 推进，本质就是并集；totalMs 过去用相加，
 * 两者语义不一致，重叠时会算出超过 100% 的覆盖率。
 */
export function unionMs(ranges: ReadonlyArray<{ start: number; end: number }>): number {
  const sorted = [...ranges].sort((a, b) => a.start - b.start)
  let total = 0
  let cursor = -Infinity
  for (const r of sorted) {
    const s = Math.max(r.start, cursor)
    if (r.end > s) total += r.end - s
    if (r.end > cursor) cursor = r.end
  }
  return total
}

/**
 * 找出互相重叠的记录 id（输入需按 start 升序，canonicalRecords 已保证）。
 * 跨设备并发补记会在同步后产生本地 V6 拦不住的重叠，这里负责让它可见。
 */
export function overlappedIds(records: ReadonlyArray<Entity<RecordData>>): Set<string> {
  const out = new Set<string>()
  let maxEnd = -Infinity
  let maxId = ''
  for (const r of records) {
    if (r.data.start < maxEnd) {
      out.add(r.id)
      out.add(maxId)
    }
    if (r.data.end > maxEnd) {
      maxEnd = r.data.end
      maxId = r.id
    }
  }
  return out
}

/** 计时停止时的可保存片段计划。 */
export interface PlannedSegment {
  start: number
  end: number
  /** 与原始计时段相比被截短（冲突部分不记录） */
  trimmed: boolean
}
export interface DroppedSegment {
  start: number
  end: number
  reason: string
}

/**
 * 计时停止前的求解：不是「冲突就拒绝」，而是算出还能记录哪些片段。
 * - 与已有记录重叠的段：尝试截到冲突记录开始前；仍 >= 1 分钟且通过 checkRange 才保留。
 * - 不足 1 分钟 / 未来时间：丢弃并说明原因。
 * needsConfirm=true 表示有片段被截短或丢弃，必须先让用户确认再结束计时，不静默丢时间。
 */
export function planTimerRanges(
  ranges: ReadonlyArray<{ start: number; end: number }>,
  ctx: RangeContext
): { keep: PlannedSegment[]; dropped: DroppedSegment[]; needsConfirm: boolean } {
  const keep: PlannedSegment[] = []
  const dropped: DroppedSegment[] = []
  let needsConfirm = false
  for (const raw of ranges) {
    let norm: { start: number; end: number }
    try {
      norm = normalizeRange(raw.start, raw.end)
      if (norm.end - norm.start < MIN) throw new Error('short')
    } catch {
      dropped.push({ start: raw.start, end: raw.end, reason: '不足 1 分钟，无法记录' })
      continue
    }
    const issue = checkRange(norm.start, norm.end, ctx)
    if (!issue) {
      keep.push({ start: norm.start, end: norm.end, trimmed: false })
      continue
    }
    if (issue.code === 'overlap') {
      const conflictStart = issue.with.data.start
      if (Number.isFinite(conflictStart) && conflictStart > norm.start) {
        const cut = { start: norm.start, end: conflictStart }
        if (cut.end - cut.start >= MIN && !checkRange(cut.start, cut.end, ctx)) {
          keep.push({ start: cut.start, end: cut.end, trimmed: true })
          needsConfirm = true
          continue
        }
      }
    }
    dropped.push({ start: norm.start, end: norm.end, reason: issue.message })
    needsConfirm = true
  }
  return { keep, dropped, needsConfirm }
}

/**
 * 冲突修正不是赋值，是求解：只返回能通过 checkRange 的候选。
 * 赋值式回填（start = 冲突.end）会造出 end <= start 的非法区间，
 * 用户点完反而多一次报错，所以候选必须先过一遍校验再交给界面。
 */
export function resolveConflict(
  start: number,
  end: number,
  conflict: Entity<RecordData>,
  ctx: RangeContext
): ConflictFix[] {
  const out: ConflictFix[] = []
  const c = conflict.data
  const offer = (s: number, e: number, label: string) => {
    if (!checkRange(s, e, ctx)) out.push({ label, start: s, end: e })
  }
  // 动态占用（进行中的计时）右端点无限，「承接其后」没有意义，只能往回缩
  if (Number.isFinite(c.end)) {
    offer(c.end, Math.max(end, c.end + MIN), `改为 ${fmtTime(c.end)} 开始`)
  }
  offer(start, c.start, `缩短到 ${fmtTime(c.start)} 结束`)
  return out
}
