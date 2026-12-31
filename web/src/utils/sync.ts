/**
 * 同步回执的判定规则（纯函数，便于单测）。
 *
 * 同步期间本地状态可能已经变化：用户可能在请求飞行途中又改了同一个实体。
 * 清 dirty 的条件必须同时满足两条，缺一不可：
 *
 * 1. **服务端有明确回执** —— 该 key 出现在本次 changes 里（已接受或被较新版本拒绝），
 *    或者被判定为非法（invalidKeys）。既没回传也没判非法 = 无回执，保留 dirty 等下次重推。
 * 2. **本地版本仍等于推送时的版本** —— 同步期间被改过就保留 dirty，
 *    否则这次新修改永远不会再被推送（丢更新）。
 */

export interface PushedRef {
  key: string
  updatedAt: number
}

export interface LocalRef {
  updatedAt: number
  dirty?: boolean
}

/** 返回本次同步后应当清掉 dirty 的 key。 */
export function keysToClear(
  pending: ReadonlyArray<PushedRef>,
  current: (key: string) => LocalRef | undefined,
  acked: ReadonlySet<string>,
  invalidKeys: ReadonlySet<string>
): string[] {
  const out: string[] = []
  for (const pushed of pending) {
    const cur = current(pushed.key)
    if (!cur || !cur.dirty) continue
    if (!invalidKeys.has(pushed.key) && !acked.has(pushed.key)) continue
    if (cur.updatedAt !== pushed.updatedAt) continue
    out.push(pushed.key)
  }
  return out
}

/**
 * 单调时间戳：本地写入必须严格新于已知版本。
 *
 * 裸 `now()` 在时钟回拨（或离线设备时钟偏慢）时会生成比服务端版本更小的 updatedAt，
 * 服务端按 LWW 判为旧版本拒绝 —— 删除被回滚、记录复活。
 */
export function nextStamp(now: number, prev?: number): number {
  return typeof prev === 'number' && Number.isFinite(prev) ? Math.max(now, prev + 1) : now
}
