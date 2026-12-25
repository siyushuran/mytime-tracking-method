import type { Entity, RecordData } from '../types'
import { canonicalRecords } from './record'
import { MIN, fmtTime, floorToMinute, startOfDay, startOfNextDay } from './time'

export interface BackfillRange {
  start: number
  end: number
  dayStart: number
  dayEnd: number
  maxEnd: number
  source: 'empty-day' | 'append' | 'explicit' | 'gap-fallback'
  clippedByNext: boolean
  nextAt?: number
}

export type BackfillResult =
  | { ok: true; range: BackfillRange }
  | {
      ok: false
      error: string
      code: 'future-day' | 'timeline-full' | 'tail-ahead' | 'future-start' | 'day-full'
      /** 提示之外可执行的动作。提示不可执行等于没提示。 */
      action?: 'edit-last'
    }

/**
 * 当天最大的空白段（>= minMs）。与 gapsOf 同一扫描方式，但只保留最大的一段。
 * 尾端无空间时用它在已有记录之间「找一个位置」，而不是把用户挡在门外。
 */
function largestGap(
  clips: ReadonlyArray<{ start: number; end: number }>,
  from: number,
  to: number,
  minMs: number
): { start: number; end: number } | null {
  let best: { start: number; end: number } | null = null
  let cursor = from
  const consider = (start: number, end: number) => {
    if (end - start < minMs) return
    if (!best || end - start > best.end - best.start) best = { start, end }
  }
  for (const c of clips) {
    consider(cursor, c.start)
    cursor = Math.max(cursor, c.end)
  }
  consider(cursor, to)
  return best
}

/**
 * 计算「补记一条」的默认起止时间。
 * - 无显式时间且当天无记录：start = 当天 00:00
 * - 无显式时间且当天有记录：start = 当天时间线尾端 maxEnd（顺延）
 * - end 默认 min(now, D24, nextAfter(start))，保证连续、不重叠、不越界
 *
 * 判定顺序按「越界原因」从粗到细排：日期本身非法 → 当天已排满 → 尾端越过当前时刻。
 * 早先把三者混在 start > limit 一个分支里，未来日期会被报成「时间线已排到 00:00」。
 */
export function computeBackfillRange(
  records: Entity<RecordData>[],
  dayTs: number,
  now: number,
  explicit?: Partial<Pick<RecordData, 'start' | 'end'>>
): BackfillResult {
  const dayStart = startOfDay(dayTs)
  const dayEnd = startOfNextDay(dayTs)

  if (dayStart > now) {
    return { ok: false, code: 'future-day', error: '不能补记未来日期' }
  }

  const clips = canonicalRecords(records)
    .map((r) => ({
      id: r.id,
      start: Math.max(r.data.start, dayStart),
      end: Math.min(r.data.end, dayEnd)
    }))
    .filter((c) => c.end > c.start)
  const maxEnd = clips.length ? Math.max(...clips.map((c) => c.end)) : dayStart

  const explicitStart = explicit?.start
  const hasExplicitStart = typeof explicitStart === 'number' && Number.isFinite(explicitStart)
  const start = hasExplicitStart ? explicitStart : maxEnd
  const limit = Math.min(now, dayEnd)

  // 排满只看当天时间线本身，与 now 无关：now 过了午夜后 maxEnd == D24 依然没有可补的空间。
  if (start >= dayEnd) {
    return { ok: false, code: 'timeline-full', error: '当天 24:00 已排满，请编辑或拆分已有记录' }
  }
  if (start > limit) {
    return hasExplicitStart
      ? { ok: false, code: 'future-start', error: '不能记录未来的时间' }
      : {
          ok: false,
          code: 'tail-ahead',
          error: `当天时间线已排到 ${fmtTime(maxEnd)}，请先调整已有记录`
        }
  }

  // 尾端贴着当前时刻（或历史日的午夜）：顺延出来的区间必然被 V3/V4 拦死。
  // 这时打开表单等于给用户一个注定失败的输入框 —— 死锁的成因不是缺一条出路，
  // 而是「补记一条」被绑死在「尾端顺延」这一个策略上。降级为「在已有记录之间找一个位置」：
  //   有空白 → 指向最大空白段（Find-a-time）
  //   无空白 → 明确告知已排满，并给出可执行动作（amend 最后一条，而不是 insert）
  if (!hasExplicitStart && start + MIN > limit) {
    const gap = largestGap(clips, dayStart, limit, MIN)
    if (gap) {
      return {
        ok: true,
        range: {
          start: gap.start,
          end: gap.end,
          dayStart,
          dayEnd,
          maxEnd,
          source: 'gap-fallback',
          clippedByNext: false
        }
      }
    }
    return {
      ok: false,
      code: 'day-full',
      error: '到当前时刻为止都已记录，没有可补的空白',
      action: 'edit-last'
    }
  }

  const nextAt = clips.reduce((m, c) => (c.start > start ? Math.min(m, c.start) : m), dayEnd)
  const explicitEnd = explicit?.end
  const hasExplicitEnd = typeof explicitEnd === 'number' && Number.isFinite(explicitEnd)

  // P1：系统可以静默修正自己生成的值，不能静默修正用户输入的值。
  // 默认 end 是系统填的 → 可以静默对齐到下一条记录的开始时间。
  // 显式 end 是用户填的 → 原样交给表单，由 V6 阻断并给出冲突信息。
  // （早先把两者都过一遍 Math.min，会把用户填的 09:20 悄悄改成 09:15，
  //   用户看到的区间和保存的区间不一致，且错误提示指向错误的原因。）
  const end = hasExplicitEnd ? explicitEnd : Math.min(floorToMinute(limit), nextAt)

  return {
    ok: true,
    range: {
      start,
      end,
      dayStart,
      dayEnd,
      maxEnd,
      source: hasExplicitStart || hasExplicitEnd ? 'explicit' : clips.length ? 'append' : 'empty-day',
      clippedByNext: !hasExplicitEnd && floorToMinute(limit) > nextAt,
      nextAt: nextAt < dayEnd ? nextAt : undefined
    }
  }
}

/** 表单顶部的默认承接说明。 */
export function backfillHint(r: BackfillRange): string {
  const parts: string[] = []
  if (r.source === 'empty-day') parts.push('当天暂无记录，从 00:00 开始')
  else if (r.source === 'append') parts.push(`开始时间已承接上一条结束时间 ${fmtTime(r.maxEnd)}`)
  else if (r.source === 'gap-fallback') {
    parts.push(`时间线已排到 ${fmtTime(r.maxEnd)}，已定位到 ${fmtTime(r.start)}–${fmtTime(r.end)} 的空白`)
  }
  if (r.clippedByNext && r.nextAt !== undefined) parts.push(`已对齐下一条记录 ${fmtTime(r.nextAt)}`)
  return parts.join('；')
}

/** 默认区间是否还有可补的空间（用于快捷按钮判断要不要直接落库）。 */
export function hasRoom(r: BackfillRange): boolean {
  return r.end - r.start >= MIN
}
