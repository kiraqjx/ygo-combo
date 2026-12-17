/**
 * 禁卡表预测图：标题 + 禁止 / 限制 / 准限制 / 无限制四行框。
 *
 * 卡图必须走同源地址（`cardImageProxyUrl`，dev / preview 由 vite 代理），
 * 卡图 CDN 不返回 CORS 头，跨域画进 canvas 会污染画布、`toBlob` 直接抛错。
 * 取不到卡图时退化成带卡名的占位块。
 */
import { cardImageProxyUrl } from './cardDb'
import { banlistLabel, type BanlistFormat } from './banlist'
import {
  PREDICTION_TIERS,
  PREDICTION_TIER_IDS,
  type PredictionCard,
  type PredictionTierMeta,
  type PredictionTiers,
} from './banPredict'

export interface BanPredictPosterInput {
  title: string
  env: BanlistFormat
  tiers: PredictionTiers
}

export interface BanPredictPosterOptions {
  /** 输出倍率，默认 1.35；过大的画布会自动降倍率 */
  scale?: number
  /** 进度回调，0~100 */
  onProgress?: (percent: number) => void
}

const FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif'
const MONO = '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace'

const W = 1480
const PAD = 56
const HEADER_H = 190
const FOOTER_H = 92
const TIER_HEAD_H = 58
const TIER_PAD = 20
const TIER_GAP = 18
const COLS = 10
const GAP = 10
const CARD_W = Math.floor((W - PAD * 2 - TIER_PAD * 2 - GAP * (COLS - 1)) / COLS)
const CARD_H = Math.round(CARD_W * 1.458)
const NAME_H = 26
const ROW_H = CARD_H + NAME_H
const ROW_GAP = 10
const BODY_PAD = 20
const EMPTY_BODY_H = 126
const PRELOAD_CONCURRENCY = 6
/** 长图容易撞画布上限，倍率同时受高度和总像素约束 */
const MAX_CANVAS_HEIGHT = 14000
const MAX_CANVAS_PIXELS = 16_000_000

interface TierBlock {
  meta: PredictionTierMeta
  cards: PredictionCard[]
  rows: number
  bodyH: number
  height: number
}

export function banPredictPosterFileName(title: string, blob: Blob): string {
  const ext = blob.type === 'image/png' ? 'png' : 'webp'
  const clean = `${title.trim() || '未命名预测'}-禁卡表预测`.replace(/[\\/:*?"<>|]/g, '_')
  return `${clean}.${ext}`
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function hexToRgba(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value
  const num = Number.parseInt(full, 16)
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let out = text
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1)
  return out.length ? `${out}…` : ''
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const all: string[] = []
  let line = ''
  for (const char of text) {
    const next = line + char
    if (ctx.measureText(next).width > maxWidth && line) {
      all.push(line)
      line = char
    } else {
      line = next
    }
  }
  if (line) all.push(line)
  if (all.length <= maxLines) return all
  const kept = all.slice(0, maxLines)
  kept[maxLines - 1] = ellipsize(ctx, `${kept[maxLines - 1]}…`, maxWidth)
  return kept
}

function fitName(ctx: CanvasRenderingContext2D, name: string, maxWidth: number, start: number): number {
  let size = start
  for (; size >= 28; size -= 2) {
    ctx.font = `700 ${size}px ${FONT}`
    if (ctx.measureText(name).width <= maxWidth) return size
  }
  return 28
}

function drawSpaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, spacing: number) {
  let cursor = x
  for (const char of text) {
    ctx.fillText(char, cursor, y)
    cursor += ctx.measureText(char).width + spacing
  }
}

function loadImage(url: string, timeout = 4000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    const timer = window.setTimeout(() => resolve(null), timeout)
    image.onload = () => {
      window.clearTimeout(timer)
      resolve(image)
    }
    image.onerror = () => {
      window.clearTimeout(timer)
      resolve(null)
    }
    image.src = url
  })
}

async function preloadCardImages(
  ids: number[],
  onProgress: (percent: number) => void,
): Promise<Map<number, HTMLImageElement>> {
  const unique = [...new Set(ids)].filter((id) => Number.isFinite(id) && id > 0)
  const images = new Map<number, HTMLImageElement>()
  if (!unique.length) {
    onProgress(62)
    return images
  }
  let cursor = 0
  let done = 0
  const worker = async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= unique.length) return
      const id = unique[index]
      const image = await loadImage(cardImageProxyUrl(id))
      if (image) images.set(id, image)
      done += 1
      onProgress(Math.round((done / unique.length) * 62))
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(PRELOAD_CONCURRENCY, unique.length) }, () => worker()),
  )
  return images
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob)
          return
        }
        canvas.toBlob((png) => {
          if (png) resolve(png)
          else reject(new Error('导出失败，当前浏览器可能不支持 canvas 编码'))
        }, 'image/png')
      },
      'image/webp',
      0.94,
    )
  })
}

function drawBackdrop(ctx: CanvasRenderingContext2D, height: number) {
  const bg = ctx.createLinearGradient(0, 0, W * 0.4, height)
  bg.addColorStop(0, '#090705')
  bg.addColorStop(0.45, '#100d09')
  bg.addColorStop(1, '#0a0806')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, height)

  const cool = ctx.createRadialGradient(W * 0.1, 40, 0, W * 0.1, 40, W * 0.95)
  cool.addColorStop(0, 'rgba(194, 162, 75, 0.20)')
  cool.addColorStop(0.5, 'rgba(194, 162, 75, 0.05)')
  cool.addColorStop(1, 'rgba(194, 162, 75, 0)')
  ctx.fillStyle = cool
  ctx.fillRect(0, 0, W, height)

  const warm = ctx.createRadialGradient(W * 0.95, height * 0.7, 0, W * 0.95, height * 0.7, W * 0.9)
  warm.addColorStop(0, 'rgba(201, 155, 60, 0.18)')
  warm.addColorStop(0.55, 'rgba(201, 155, 60, 0.04)')
  warm.addColorStop(1, 'rgba(201, 155, 60, 0)')
  ctx.fillStyle = warm
  ctx.fillRect(0, 0, W, height)

  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.02)'
  ctx.lineWidth = 1
  for (let x = 0; x <= W; x += 48) {
    ctx.beginPath()
    ctx.moveTo(x + 0.5, 0)
    ctx.lineTo(x + 0.5, height)
    ctx.stroke()
  }
  for (let y = 0; y <= height; y += 48) {
    ctx.beginPath()
    ctx.moveTo(0, y + 0.5)
    ctx.lineTo(W, y + 0.5)
    ctx.stroke()
  }
  ctx.restore()
}

function drawHeader(ctx: CanvasRenderingContext2D, input: BanPredictPosterInput, total: number) {
  ctx.save()
  ctx.fillStyle = 'rgba(194, 162, 75, 0.62)'
  ctx.font = `600 12px ${MONO}`
  drawSpaced(ctx, 'BANLIST PREDICTION', PAD, 52, 4)

  const title = input.title.trim() || '未命名预测'
  const maxTitle = W - PAD * 2 - 220
  const size = fitName(ctx, title, maxTitle, 52)
  ctx.font = `700 ${size}px ${FONT}`
  const grad = ctx.createLinearGradient(PAD, 0, PAD + 820, 0)
  grad.addColorStop(0, '#fdf6e6')
  grad.addColorStop(0.55, '#f0dfba')
  grad.addColorStop(1, '#c2a24b')
  ctx.fillStyle = grad
  ctx.fillText(ellipsize(ctx, title, maxTitle), PAD, 52 + size + 10)

  const stamp = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
  ctx.font = `500 14px ${FONT}`
  ctx.fillStyle = 'rgba(190, 174, 148, 0.72)'
  ctx.fillText(
    `${banlistLabel(input.env)} 环境 · 共 ${total} 张预测卡 · ${stamp}`,
    PAD,
    52 + size + 10 + 30,
  )

  // 右上角环境徽章
  const badgeW = 154
  const badgeH = 58
  const badgeX = W - PAD - badgeW
  const badgeY = 52
  roundRect(ctx, badgeX, badgeY, badgeW, badgeH, 12)
  ctx.fillStyle = hexToRgba('#c2a24b', 0.1)
  ctx.fill()
  roundRect(ctx, badgeX + 0.5, badgeY + 0.5, badgeW - 1, badgeH - 1, 12)
  ctx.strokeStyle = hexToRgba('#c2a24b', 0.4)
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.textAlign = 'center'
  ctx.font = `700 22px ${FONT}`
  ctx.fillStyle = 'rgba(240, 211, 138, 0.95)'
  ctx.fillText(banlistLabel(input.env), badgeX + badgeW / 2, badgeY + 30)
  ctx.font = `600 9px ${MONO}`
  ctx.fillStyle = 'rgba(194, 162, 75, 0.58)'
  ctx.fillText('ENVIRONMENT', badgeX + badgeW / 2, badgeY + 46)
  ctx.textAlign = 'left'

  const line = ctx.createLinearGradient(PAD, 0, W - PAD, 0)
  line.addColorStop(0, 'rgba(194, 162, 75, 0.55)')
  line.addColorStop(0.45, 'rgba(194, 162, 75, 0.12)')
  line.addColorStop(1, 'rgba(201, 155, 60, 0.02)')
  ctx.fillStyle = line
  ctx.fillRect(PAD, HEADER_H - 22, W - PAD * 2, 1.5)
  ctx.restore()
}

function drawPlaceholder(
  ctx: CanvasRenderingContext2D,
  card: PredictionCard,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const grad = ctx.createLinearGradient(x, y, x + w, y + h)
  grad.addColorStop(0, '#271e14')
  grad.addColorStop(0.55, '#1c1610')
  grad.addColorStop(1, '#120e09')
  ctx.fillStyle = grad
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = 'rgba(224, 210, 184, 0.86)'
  ctx.font = `600 12px ${FONT}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  const lines = wrapLines(ctx, card.name || `#${card.id}`, w - 16, 4)
  lines.forEach((line, index) => {
    ctx.fillText(line, x + 8, y + h / 2 - ((lines.length - 1) * 15) / 2 + index * 15 + 4)
  })
}

function drawCard(
  ctx: CanvasRenderingContext2D,
  card: PredictionCard,
  image: HTMLImageElement | undefined,
  accent: string,
  x: number,
  y: number,
) {
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'
  ctx.shadowBlur = 10
  ctx.shadowOffsetY = 4
  roundRect(ctx, x, y, CARD_W, CARD_H, 8)
  ctx.fillStyle = '#14100b'
  ctx.fill()
  ctx.restore()

  ctx.save()
  roundRect(ctx, x, y, CARD_W, CARD_H, 8)
  ctx.clip()
  if (image) {
    ctx.drawImage(image, x, y, CARD_W, CARD_H)
  } else {
    drawPlaceholder(ctx, card, x, y, CARD_W, CARD_H)
  }
  const sheen = ctx.createLinearGradient(x, y, x, y + CARD_H * 0.4)
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.13)')
  sheen.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = sheen
  ctx.fillRect(x, y, CARD_W, CARD_H * 0.4)
  ctx.restore()

  roundRect(ctx, x + 0.5, y + 0.5, CARD_W - 1, CARD_H - 1, 8)
  ctx.strokeStyle = hexToRgba(accent, 0.32)
  ctx.lineWidth = 1
  ctx.stroke()

  ctx.save()
  ctx.font = `500 12px ${FONT}`
  ctx.fillStyle = 'rgba(236, 228, 214, 0.82)'
  ctx.fillText(ellipsize(ctx, card.name || `#${card.id}`, CARD_W), x, y + CARD_H + 18)
  ctx.restore()
}

function drawTier(
  ctx: CanvasRenderingContext2D,
  block: TierBlock,
  images: Map<number, HTMLImageElement>,
  y: number,
) {
  const innerX = PAD + TIER_PAD
  const meta = block.meta

  // 外框
  roundRect(ctx, PAD, y, W - PAD * 2, block.height, 16)
  ctx.fillStyle = 'rgba(20, 15, 10, 0.62)'
  ctx.fill()
  roundRect(ctx, PAD + 0.5, y + 0.5, W - PAD * 2 - 1, block.height - 1, 16)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)'
  ctx.lineWidth = 1
  ctx.stroke()

  // 顶部淡色带
  ctx.save()
  roundRect(ctx, PAD, y, W - PAD * 2, block.height, 16)
  ctx.clip()
  const band = ctx.createLinearGradient(innerX, 0, W - PAD, 0)
  band.addColorStop(0, hexToRgba(meta.accent, 0.16))
  band.addColorStop(0.55, hexToRgba(meta.accent, 0.04))
  band.addColorStop(1, hexToRgba(meta.accent, 0))
  ctx.fillStyle = band
  ctx.fillRect(PAD, y, W - PAD * 2, TIER_HEAD_H)
  ctx.restore()

  // 标题行
  ctx.save()
  const marker = ctx.createLinearGradient(0, y + 16, 0, y + 46)
  marker.addColorStop(0, meta.accent)
  marker.addColorStop(1, hexToRgba(meta.accent, 0.15))
  roundRect(ctx, innerX, y + 16, 5, 28, 2)
  ctx.fillStyle = marker
  ctx.fill()

  ctx.font = `700 24px ${FONT}`
  ctx.fillStyle = 'rgba(250, 243, 228, 0.95)'
  const labelX = innerX + 18
  ctx.fillText(meta.label, labelX, y + 40)
  const labelW = ctx.measureText(meta.label).width

  ctx.font = `500 13px ${FONT}`
  ctx.fillStyle = 'rgba(190, 174, 148, 0.62)'
  ctx.fillText(meta.hint, labelX + labelW + 14, y + 38)

  ctx.textAlign = 'right'
  ctx.font = `700 15px ${MONO}`
  ctx.fillStyle = hexToRgba(meta.accent, 0.92)
  ctx.fillText(`${block.cards.length} 张`, W - PAD - TIER_PAD, y + 38)
  ctx.textAlign = 'left'

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.055)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(innerX, y + TIER_HEAD_H + 0.5)
  ctx.lineTo(W - PAD - TIER_PAD, y + TIER_HEAD_H + 0.5)
  ctx.stroke()
  ctx.restore()

  // 卡片区
  const bodyTop = y + TIER_HEAD_H
  if (!block.cards.length) {
    ctx.save()
    ctx.font = `500 14px ${FONT}`
    ctx.fillStyle = 'rgba(190, 174, 148, 0.34)'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('暂无预测', W / 2, bodyTop + block.bodyH / 2)
    ctx.restore()
    return
  }

  block.cards.forEach((card, index) => {
    const col = index % COLS
    const row = Math.floor(index / COLS)
    const x = innerX + col * (CARD_W + GAP)
    const cardY = bodyTop + BODY_PAD + row * (ROW_H + ROW_GAP)
    drawCard(ctx, card, images.get(card.id), meta.accent, x, cardY)
  })
}

function drawFooter(
  ctx: CanvasRenderingContext2D,
  height: number,
  input: BanPredictPosterInput,
  tiers: PredictionTiers,
) {
  const y = height - FOOTER_H
  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(PAD, y + 1)
  ctx.lineTo(W - PAD, y + 1)
  ctx.stroke()

  ctx.font = `600 13px ${FONT}`
  ctx.fillStyle = 'rgba(240, 211, 138, 0.75)'
  const brand = 'ygo-combo'
  ctx.fillText(brand, PAD, y + 40)
  const brandW = ctx.measureText(brand).width
  ctx.font = `400 12px ${FONT}`
  ctx.fillStyle = 'rgba(178, 163, 138, 0.42)'
  ctx.fillText('禁卡表预测', PAD + brandW + 12, y + 40)

  ctx.textAlign = 'right'
  ctx.fillStyle = 'rgba(178, 163, 138, 0.45)'
  const summary = PREDICTION_TIER_IDS.map(
    (id) => `${PREDICTION_TIERS.find((item) => item.id === id)?.short || id} ${tiers[id].length}`,
  ).join(' · ')
  ctx.fillText(summary, W - PAD, y + 40)
  ctx.fillStyle = 'rgba(178, 163, 138, 0.3)'
  ctx.fillText(`${banlistLabel(input.env)} 环境`, W - PAD, y + 62)
  ctx.restore()
}

/**
 * 渲染一张禁卡表预测图（标题 + 四行框）。
 * 返回的 Blob 可能是 webp 或 png，调用方按 `blob.type` 取后缀即可。
 */
export async function renderBanPredictPoster(
  input: BanPredictPosterInput,
  options: BanPredictPosterOptions = {},
): Promise<Blob> {
  const onProgress = options.onProgress ?? (() => {})
  const tiers = input.tiers
  const total = PREDICTION_TIER_IDS.reduce((sum, id) => sum + (tiers[id]?.length ?? 0), 0)

  const blocks: TierBlock[] = PREDICTION_TIERS.map((meta) => {
    const cards = tiers[meta.id] ?? []
    const rows = cards.length ? Math.ceil(cards.length / COLS) : 0
    const bodyH = rows ? rows * ROW_H + (rows - 1) * ROW_GAP + BODY_PAD * 2 : EMPTY_BODY_H
    return { meta, cards, rows, bodyH, height: TIER_HEAD_H + bodyH }
  })
  const tiersH =
    blocks.reduce((sum, block) => sum + block.height, 0) + TIER_GAP * (blocks.length - 1)
  const height = HEADER_H + tiersH + 24 + FOOTER_H

  const baseScale = Math.max(1, options.scale ?? 1.35)
  const scale = Math.max(
    0.75,
    Math.min(baseScale, MAX_CANVAS_HEIGHT / height, Math.sqrt(MAX_CANVAS_PIXELS / (W * height))),
  )

  const canvas = document.createElement('canvas')
  canvas.width = Math.round(W * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前浏览器不支持 canvas，无法导出预测图')
  ctx.scale(scale, scale)

  const ids = PREDICTION_TIER_IDS.flatMap((id) => (tiers[id] ?? []).map((card) => card.id))
  onProgress(4)
  const images = await preloadCardImages(ids, onProgress)
  onProgress(66)

  drawBackdrop(ctx, height)
  drawHeader(ctx, input, total)
  onProgress(72)

  let cursorY = HEADER_H
  blocks.forEach((block, index) => {
    drawTier(ctx, block, images, cursorY)
    cursorY += block.height + TIER_GAP
    onProgress(72 + Math.round(((index + 1) / blocks.length) * 22))
  })

  drawFooter(ctx, height, input, tiers)
  onProgress(96)

  const blob = await canvasToBlob(canvas)
  onProgress(100)
  return blob
}
