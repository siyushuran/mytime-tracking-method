<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { CardSpec } from '../utils/card'
import { applySheen, cardTheme, CARD_H, CARD_W, drawCardFace, type Light } from '../utils/cardCanvas'

const props = defineProps<{ spec: CardSpec }>()

const front = ref<HTMLCanvasElement | null>(null)
const back = ref<HTMLCanvasElement | null>(null)
const flipped = ref(false)
const lit = ref(false)
const rx = ref(0)
const ry = ref(0)
const light = ref<Light>({ x: 0, y: 0 })

const theme = computed(() => cardTheme(props.spec.edition))
let baseFront: HTMLCanvasElement | null = null
let baseBack: HTMLCanvasElement | null = null
let raf = 0

function makeBase(face: 'front' | 'back'): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = CARD_W
  c.height = CARD_H
  const ctx = c.getContext('2d')
  if (ctx) drawCardFace(ctx, CARD_W, CARD_H, face, props.spec, { x: 0, y: 0 })
  return c
}

function paint() {
  raf = 0
  for (const [el, base] of [
    [front.value, baseFront],
    [back.value, baseBack]
  ] as const) {
    if (!el || !base) continue
    const ctx = el.getContext('2d')
    if (!ctx) continue
    ctx.clearRect(0, 0, CARD_W, CARD_H)
    ctx.drawImage(base, 0, 0)
    if (lit.value) applySheen(ctx, CARD_W, CARD_H, props.spec.edition, light.value)
  }
}

function schedulePaint() {
  if (!raf) raf = requestAnimationFrame(paint)
}

function rebuild() {
  baseFront = makeBase('front')
  baseBack = makeBase('back')
  schedulePaint()
}

onMounted(rebuild)
watch(() => props.spec, rebuild, { deep: true })

function onMove(e: PointerEvent) {
  if (e.pointerType !== 'mouse' || !front.value) return
  const r = front.value.getBoundingClientRect()
  const x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2))
  const y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2))
  lit.value = true
  rx.value = -y * 6
  ry.value = x * 8
  light.value = { x, y }
  schedulePaint()
}

function onLeave() {
  lit.value = false
  rx.value = 0
  ry.value = 0
  light.value = { x: 0, y: 0 }
  schedulePaint()
}

function toggle() {
  flipped.value = !flipped.value
}

/** 导出正反两面合图（PNG），离线可用。 */
function saveImage() {
  const scale = 1.2
  const cw = Math.round(CARD_W * scale)
  const ch = Math.round(CARD_H * scale)
  const pad = Math.round(70 * scale)
  const gap = Math.round(54 * scale)
  const out = document.createElement('canvas')
  out.width = cw + pad * 2
  out.height = ch * 2 + pad * 2 + gap
  const ctx = out.getContext('2d')
  if (!ctx) return
  ctx.fillStyle = theme.value.ground
  ctx.fillRect(0, 0, out.width, out.height)
  for (const [i, face] of (['front', 'back'] as const).entries()) {
    ctx.save()
    ctx.translate(pad, pad + i * (ch + gap))
    drawCardFace(ctx, cw, ch, face, props.spec, { x: 0, y: 0 })
    ctx.restore()
  }
  const name = `mytime-card-${props.spec.name.replace(/[^\w\u4e00-\u9fa5-]/g, '') || 'me'}.png`
  const a = document.createElement('a')
  a.download = name
  a.href = out.toDataURL('image/png')
  a.click()
}

defineExpose({ saveImage })
</script>

<template>
  <div class="tc-stage" :class="{ flipped }" :style="{ '--ground': theme.ground, '--edge': theme.edge }">
    <span class="tc-ground" aria-hidden="true" />
    <button
      type="button"
      class="tc-card"
      :class="{ 'tc-lit': lit, flipped }"
      :style="{ '--rx': `${rx}deg`, '--ry': `${ry}deg` }"
      aria-label="点击翻转时间藏卡"
      title="点击翻转"
      @pointermove="onMove"
      @pointerleave="onLeave"
      @click="toggle"
    >
      <span class="tc-flip">
        <span v-for="z in [-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75]" :key="z" class="tc-edge" :style="{ '--z': z }" />
        <span class="tc-face tc-front"><canvas ref="front" :width="CARD_W" :height="CARD_H" /></span>
        <span class="tc-face tc-back"><canvas ref="back" :width="CARD_W" :height="CARD_H" /></span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.tc-stage {
  position: relative;
  display: flex;
  justify-content: center;
  padding: 40px 20px 46px;
  perspective: 1600px;
  background: var(--ground);
  border-radius: 20px;
  overflow: hidden;
  animation: tc-in 0.35s cubic-bezier(0.23, 1, 0.32, 1);
}
@keyframes tc-in {
  from {
    opacity: 0;
    transform: translateY(10px) scale(0.98);
  }
}
.tc-ground {
  position: absolute;
  left: 50%;
  top: 44px;
  width: 86%;
  max-width: 534px;
  aspect-ratio: 860 / 536;
  margin: 8.8% 0 0 -43%;
  border-radius: 8% / 14%;
  background: rgba(38, 32, 24, 0.34);
  filter: blur(18px);
  transform: scaleX(var(--sx, 1));
  opacity: calc(1 - var(--lift, 0) * 0.35);
  pointer-events: none;
}
.tc-card {
  --t: 2px;
  position: relative;
  width: min(620px, 100%);
  aspect-ratio: 1000 / 631;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
  color: inherit;
  border-radius: 3.8% / 6.02%;
  transform: rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg));
  transform-style: preserve-3d;
  transition: transform 0.32s cubic-bezier(0.23, 1, 0.32, 1);
  -webkit-tap-highlight-color: transparent;
}
.tc-card.tc-lit {
  transition-duration: 0.12s;
}
.tc-stage.flipped {
  --lift: 1;
  --sx: 0.9;
}
.tc-card.flipped {
  --flip: 180deg;
  transition-duration: 0.75s;
}
.tc-ground {
  transition: transform 0.75s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.75s ease;
}
.tc-card:focus-visible .tc-face {
  box-shadow: 0 0 0 2px var(--ground), 0 0 0 4px #8d8b85;
}
.tc-flip {
  position: absolute;
  inset: 0;
  transform: rotateY(var(--flip, 0deg));
  transform-style: preserve-3d;
  transition: transform 0.75s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.tc-face,
.tc-edge {
  position: absolute;
  inset: 0;
  border-radius: 3.8% / 6.02%;
}
.tc-face {
  overflow: hidden;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -1px 0 rgba(0, 0, 0, 0.12);
}
.tc-face canvas {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
}
.tc-edge {
  background: var(--edge);
  transform: translateZ(calc(var(--t) * var(--z, 0)));
}
.tc-front {
  transform: translateZ(var(--t));
}
.tc-back {
  transform: rotateY(180deg) translateZ(var(--t));
}
@media (prefers-reduced-motion: reduce) {
  .tc-flip,
  .tc-card {
    transition-duration: 0.01s;
  }
}
</style>
