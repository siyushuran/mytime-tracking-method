import type { CardSpec, Edition } from './card'
import { EDITIONS, fmtCardDuration, fmtNo } from './card'

export const CARD_W = 1000
export const CARD_H = 631

export interface Light {
  x: number // -1..1
  y: number // -1..1
}

interface Palette {
  paper: string
  paper2: string
  ink: string
  sub: string
  hair: string
  metal: [string, string, string, string, string]
  sheen: string
}

const PALETTES: Record<Edition, Palette> = {
  silver: {
    paper: '#f4f1ea',
    paper2: '#e8e4da',
    ink: '#262522',
    sub: '#6f6c66',
    hair: 'rgba(38, 37, 34, 0.14)',
    metal: ['#6d6c68', '#d8d6d0', '#8d8b85', '#fbfaf7', '#565551'],
    sheen: 'rgba(255,255,255,0.34)'
  },
  platinum: {
    paper: '#191b1e',
    paper2: '#101113',
    ink: '#f0eee8',
    sub: '#a19c93',
    hair: 'rgba(240, 238, 232, 0.16)',
    metal: ['#6b7178', '#e9edf2', '#9aa2ab', '#ffffff', '#4c5158'],
    sheen: 'rgba(255,255,255,0.16)'
  },
  gold: {
    paper: '#171512',
    paper2: '#0f0d0a',
    ink: '#f4ecdc',
    sub: '#b0a48f',
    hair: 'rgba(244, 236, 220, 0.18)',
    metal: ['#7c5d2a', '#f2d79b', '#b8914c', '#fff4d4', '#5e431b'],
    sheen: 'rgba(255,236,190,0.18)'
  }
}

export function cardTheme(edition: Edition): { ground: string; edge: string; paper: string } {
  const p = PALETTES[edition]
  return {
    ground: edition === 'silver' ? '#e8e6e1' : '#1d1c1a',
    edge: p.paper2,
    paper: p.paper
  }
}

const SERIF = 'Georgia, "Times New Roman", "Songti SC", "STSong", serif'
const SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif'

/** 确定性 PRNG：同一用户得到同一张雕刻纹路。 */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

export function metalGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  m: Palette['metal'],
  light: Light
): CanvasGradient {
  const g = ctx.createLinearGradient(x0, y0, x1, y1)
  const shift = Math.max(-0.22, Math.min(0.22, light.x * 0.16 + light.y * 0.08))
  const stop = (i: number) => Math.max(0, Math.min(1, i / 4 + shift))
  const sorted = [0, 1, 2, 3, 4].sort((a, b) => stop(a) - stop(b))
  for (const i of sorted) g.addColorStop(stop(i), m[i])
  return g
}

/** 棉纸底纹：渐变 + 细颗粒 + 少量纤维，只生成一次并缓存。 */
function drawPaper(ctx: CanvasRenderingContext2D, p: Palette, seed: number) {
  const base = ctx.createRadialGradient(CARD_W * 0.45, CARD_H * 0.34, 60, CARD_W * 0.5, CARD_H * 0.5, 760)
  base.addColorStop(0, p.paper)
  base.addColorStop(1, p.paper2)
  ctx.fillStyle = base
  ctx.fillRect(0, 0, CARD_W, CARD_H)

  const rand = rng(seed ^ 0x9e3779b9)
  const dark = p.paper === '#f4f1ea'
  const grain = dark ? 'rgba(60,52,40,' : 'rgba(255,255,255,'
  for (let i = 0; i < 5200; i++) {
    ctx.fillStyle = `${grain}${(0.012 + rand() * 0.035).toFixed(3)})`
    ctx.fillRect(rand() * CARD_W, rand() * CARD_H, 1 + rand() * 1.1, 1 + rand() * 1.1)
  }
  ctx.strokeStyle = `${grain}0.035)`
  ctx.lineWidth = 0.6
  for (let i = 0; i < 90; i++) {
    const x = rand() * CARD_W
    const y = rand() * CARD_H
    const len = 6 + rand() * 26
    const ang = rand() * Math.PI
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len)
    ctx.stroke()
  }

  // 内框双细线
  ctx.strokeStyle = p.hair
  ctx.lineWidth = 1
  ctx.strokeRect(26.5, 26.5, CARD_W - 53, CARD_H - 53)
  ctx.strokeStyle = p.hair.replace('0.14', '0.07').replace('0.16', '0.08').replace('0.18', '0.09')
  ctx.strokeRect(32.5, 32.5, CARD_W - 65, CARD_H - 65)
}

/** 时刻盘：细刻度 + 由用户编号决定的星点，构成主视觉的底盘。 */
function drawDial(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  p: Palette,
  light: Light,
  rand: () => number,
  ticks = 60
) {
  const metal = metalGradient(ctx, cx - r, cy - r, cx + r, cy + r, p.metal, light)
  ctx.strokeStyle = metal
  ctx.lineWidth = 1.1
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.stroke()

  ctx.globalAlpha = 0.45
  ctx.beginPath()
  ctx.arc(cx, cy, r - 11, 0, Math.PI * 2)
  ctx.stroke()

  ctx.globalAlpha = 1
  for (let i = 0; i < ticks; i++) {
    const a = (i / ticks) * Math.PI * 2 - Math.PI / 2
    const major = i % 5 === 0
    const inner = r - (major ? 12 : 6)
    ctx.strokeStyle = metal
    ctx.lineWidth = major ? 1.4 : 0.7
    ctx.globalAlpha = major ? 0.85 : 0.38
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner)
    ctx.lineTo(cx + Math.cos(a) * (r - 1), cy + Math.sin(a) * (r - 1))
    ctx.stroke()
  }
  // 编号决定的星点
  ctx.globalAlpha = 0.7
  for (let i = 0; i < 12; i++) {
    const a = rand() * Math.PI * 2
    const d = r + 7 + rand() * 16
    const s = 0.9 + rand() * 1.3
    ctx.fillStyle = metal
    ctx.beginPath()
    ctx.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, s, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

/** 沙漏轮廓（以 cx, cy 为中心，半宽 hw、半高 hh）。 */
function hourglassPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, hw: number, hh: number) {
  const top = cy - hh
  const bot = cy + hh
  ctx.beginPath()
  ctx.moveTo(cx - hw, top)
  ctx.lineTo(cx + hw, top)
  ctx.bezierCurveTo(cx + hw, cy - hh * 0.34, cx + hw * 0.15, cy - hh * 0.15, cx + hw * 0.055, cy)
  ctx.bezierCurveTo(cx + hw * 0.15, cy + hh * 0.15, cx + hw, cy + hh * 0.34, cx + hw, bot)
  ctx.lineTo(cx - hw, bot)
  ctx.bezierCurveTo(cx - hw, cy + hh * 0.34, cx - hw * 0.15, cy + hh * 0.15, cx - hw * 0.055, cy)
  ctx.bezierCurveTo(cx - hw * 0.15, cy - hh * 0.15, cx - hw, cy - hh * 0.34, cx - hw, top)
  ctx.closePath()
}

/** 压印沙漏：金属边框 + 由用户 id 生成的排线 + 随累计时长增减的沙。 */
function drawHourglass(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  hw: number,
  hh: number,
  p: Palette,
  light: Light,
  rand: () => number,
  fillRatio: number
) {
  const metal = metalGradient(ctx, cx - hw, cy - hh, cx + hw, cy + hh, p.metal, light)
  ctx.save()
  hourglassPath(ctx, cx, cy, hw, hh)
  ctx.clip()

  // 玻璃排线（横向细线 + 轻微起伏，每人不同）
  ctx.strokeStyle = metal
  ctx.lineWidth = 0.75
  for (let y = cy - hh; y <= cy + hh; y += 3.4) {
    const jitter = (rand() - 0.5) * 1.4
    ctx.globalAlpha = 0.12 + 0.14 * Math.abs(Math.sin((y - cy) / 24))
    ctx.beginPath()
    for (let x = cx - hw; x <= cx + hw; x += 8) {
      const yy = y + jitter + Math.sin((x - cx) / 18 + y / 27) * 0.9
      if (x === cx - hw) ctx.moveTo(x, yy)
      else ctx.lineTo(x, yy)
    }
    ctx.stroke()
  }

  // 下仓沙堆：交叉排线 + 顶部沙丘曲线
  const sandTop = cy + hh * (1 - 0.08 - 0.62 * Math.min(1, Math.max(0, fillRatio)))
  ctx.globalAlpha = 0.9
  ctx.beginPath()
  ctx.moveTo(cx - hw, cy + hh)
  ctx.lineTo(cx + hw, cy + hh)
  ctx.lineTo(cx + hw, sandTop + 14)
  ctx.quadraticCurveTo(cx, sandTop - 9, cx - hw, sandTop + 14)
  ctx.closePath()
  ctx.save()
  ctx.clip()
  ctx.strokeStyle = metal
  ctx.lineWidth = 0.9
  for (let d = -hh * 2; d < hh * 2; d += 4.2) {
    ctx.globalAlpha = 0.34 + rand() * 0.22
    ctx.beginPath()
    ctx.moveTo(cx - hw + d, cy + hh)
    ctx.lineTo(cx - hw + d + hh * 1.2, cy - hh)
    ctx.stroke()
  }
  ctx.restore()

  // 细沙流
  ctx.globalAlpha = 0.75
  for (let y = cy + 4; y < sandTop - 4; y += 5) {
    ctx.fillStyle = metal
    ctx.beginPath()
    ctx.arc(cx + (rand() - 0.5) * 2.2, y, 0.7 + rand() * 0.6, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()

  // 外框与上下横梁
  ctx.globalAlpha = 1
  ctx.strokeStyle = metal
  ctx.lineWidth = 2.2
  hourglassPath(ctx, cx, cy, hw, hh)
  ctx.stroke()
  ctx.lineWidth = 4.5
  ctx.lineCap = 'round'
  for (const y of [cy - hh, cy + hh]) {
    ctx.beginPath()
    ctx.moveTo(cx - hw - 12, y)
    ctx.lineTo(cx + hw + 12, y)
    ctx.stroke()
  }
  ctx.lineWidth = 1.1
  ctx.globalAlpha = 0.6
  for (const y of [cy - hh - 7, cy + hh + 7]) {
    ctx.beginPath()
    ctx.moveTo(cx - hw - 6, y)
    ctx.lineTo(cx + hw + 6, y)
    ctx.stroke()
  }
  ctx.globalAlpha = 1
}

/** 在已缓存的卡面上叠加跟随指针的金属高光。 */
export function applySheen(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  edition: Edition,
  light: Light
) {
  ctx.save()
  ctx.scale(w / CARD_W, h / CARD_H)
  drawSheen(ctx, PALETTES[edition], light)
  ctx.restore()
}

/** 金属高光：跟随指针移动，斜向掠过卡面。 */
function drawSheen(ctx: CanvasRenderingContext2D, p: Palette, light: Light) {
  const cx = CARD_W / 2 + light.x * 260
  const cy = CARD_H / 2 + light.y * 180
  const g = ctx.createRadialGradient(cx, cy, 10, cx, cy, 520)
  g.addColorStop(0, p.sheen)
  g.addColorStop(0.55, 'rgba(255,255,255,0.04)')
  g.addColorStop(1, 'rgba(0,0,0,0.06)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, CARD_W, CARD_H)
}

function tracked(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  spacing: number,
  align: 'center' | 'left' = 'center'
) {
  const chars = [...text]
  const width = chars.reduce((a, c) => a + ctx.measureText(c).width + spacing, -spacing)
  let cur = align === 'center' ? x - width / 2 : x
  ctx.textAlign = 'left'
  for (const c of chars) {
    ctx.fillText(c, cur, y)
    cur += ctx.measureText(c).width + spacing
  }
}

/** 绘制卡面；w/h 决定导出分辨率，内部统一按 1000×631 逻辑坐标。 */
export function drawCardFace(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  face: 'front' | 'back',
  spec: CardSpec,
  light: Light = { x: 0, y: 0 }
) {
  const p = PALETTES[spec.edition]
  const seed = spec.no * 2654435761
  const rand = rng(seed ^ (face === 'front' ? 0x1234 : 0x5678))
  ctx.save()
  ctx.scale(w / CARD_W, h / CARD_H)
  drawPaper(ctx, p, seed)

  if (face === 'front') {
    const cx = 500
    const cy = 232
    drawDial(ctx, cx, cy, 140, p, light, rand)
    drawHourglass(ctx, cx, cy, 52, 88, p, light, rand, spec.totalMs / (500 * 60 * 60_000))

    ctx.fillStyle = p.ink
    ctx.font = `400 54px ${SERIF}`
    ctx.textAlign = 'center'
    const name = spec.name.length > 16 ? `${spec.name.slice(0, 15)}…` : spec.name
    ctx.fillText(name, cx, 424)

    ctx.fillStyle = p.sub
    ctx.font = `500 14px ${SANS}`
    tracked(ctx, spec.role, cx, 466, 5)

    ctx.strokeStyle = p.hair
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(cx - 26, 500)
    ctx.lineTo(cx + 26, 500)
    ctx.stroke()

    ctx.fillStyle = p.sub
    ctx.font = `400 13px ${SERIF}`
    tracked(ctx, fmtNo(spec.no), cx, 546, 2.2)
  } else {
    // 背面：放大的时刻盘溢出卡边，与正面沙漏呼应
    ctx.save()
    ctx.beginPath()
    ctx.rect(26, 26, CARD_W - 52, CARD_H - 52)
    ctx.clip()
    drawDial(ctx, 748, 486, 330, p, light, rand, 120)
    drawDial(ctx, 748, 486, 244, p, light, rand, 96)
    ctx.globalAlpha = 0.22
    ctx.strokeStyle = metalGradient(ctx, 400, 120, 900, 620, p.metal, light)
    ctx.lineWidth = 1
    for (let i = 0; i < 34; i++) {
      const y = 80 + i * 16
      ctx.beginPath()
      ctx.moveTo(420, y)
      ctx.lineTo(980, y - 180)
      ctx.stroke()
    }
    ctx.restore()

    ctx.fillStyle = p.sub
    ctx.font = `500 13px ${SANS}`
    const since = spec.since
      ? new Date(spec.since)
      : null
    const sinceText = since
      ? `自 ${since.getFullYear()}.${String(since.getMonth() + 1).padStart(2, '0')}.${String(
          since.getDate()
        ).padStart(2, '0')} 起`
      : '等待第一条记录'
    tracked(ctx, sinceText, 76, 104, 2, 'left')

    ctx.fillStyle = p.ink
    ctx.font = `400 52px ${SERIF}`
    ctx.textAlign = 'left'
    ctx.fillText(fmtCardDuration(spec.totalMs), 76, 192)

    ctx.fillStyle = p.sub
    ctx.font = `400 15px ${SANS}`
    ctx.fillText(`共 ${spec.count} 条记录 · 覆盖 ${spec.days} 天`, 78, 236)

    ctx.strokeStyle = p.hair
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(76, 274)
    ctx.lineTo(470, 274)
    ctx.stroke()

    ctx.fillStyle = p.sub
    ctx.font = `400 15px ${SANS}`
    if (spec.topActivity) ctx.fillText(`最常做：${spec.topActivity}`, 78, 318)
    ctx.fillText(`${EDITIONS[spec.edition].label} · ${spec.role}`, 78, 352)

    ctx.font = `400 12px ${SANS}`
    tracked(ctx, `MYTIME  ·  ${fmtNo(spec.no)}`, 76, 556, 2.4, 'left')
  }

  drawSheen(ctx, p, light)
  ctx.restore()
}
