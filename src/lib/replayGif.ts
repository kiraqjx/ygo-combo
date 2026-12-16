/**
 * 录像回放动图：把一份 .yrp 录像按对战区的决斗盘画面重放成 GIF。
 *
 * 数据来自 `captureReplayFrames()`（重放内核时录下的每个步骤的盘面快照），
 * 这里只负责把盘面画成 canvas 帧：双方半场的怪兽区 / 魔陷区 / 灵摆区 /
 * 额外怪兽区 / 场地 / 墓地 / 除外 / 手卡，加上回合阶段和当前动作条。
 *
 * 编码用 `gifenc`：先抽几帧画面统计一套全局 256 色调色板，之后每帧只写
 * 像素索引，不重复写色表。卡图必须走同源地址（`cardImageProxyUrl`），
 * 否则跨域图会污染画布、`getImageData` 直接抛错。
 */
import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import { cardImageProxyUrl } from './cardDb'
import { PHASE_LABELS, isAttackPosition, isFaceDown } from './duel/labels'
import type { DuelCardView, DuelHistoryFrame, DuelPlayerView, DuelStateView } from './duel/types'
import { ellipsize, roundRect, wrapLines } from './replayPoster'

const FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif'
const MONO = '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace'

const W = 640
const H = 624
const M = 16
const CARD_W = 44
const CARD_H = 64
const CARD_GAP = 4
/** 魔陷区 0-4 + 两侧灵摆区 5-6 拼成一行 7 格 */
const SPELL_ROW_X = Math.round((W - (7 * CARD_W + 6 * CARD_GAP)) / 2)
const MONSTER_ROW_X = Math.round((W - (5 * CARD_W + 4 * CARD_GAP)) / 2)
const FIELD_X = 24
const PILE_X = 516
const PILE_GAP = 6
const EMZ_X = [258, 338]
const HAND_BACK_W = 26
const HAND_BACK_H = 38
const HAND_CARD_W = 40
const HAND_CARD_H = 58
const HAND_MAX = 8
const HAND_BACK_MAX = 10

const HEADER_H = 50
const OPP_INFO_Y = 52
const OPP_HAND_Y = 72
const OPP_SPELLS_Y = 114
const OPP_MONSTERS_Y = 182
const EMZ_Y = 250
const MY_MONSTERS_Y = 318
const MY_SPELLS_Y = 386
const MY_HAND_Y = 452
const MY_INFO_Y = 518
const ACTION_Y = 544
const ACTION_H = 64
const INFO_H = 18

/** 最多输出多少帧：一局上百个步骤时按桶挑选，保留关键动作 */
const MAX_FRAMES = 44
const PALETTE_COLORS = 256
const PALETTE_FORMAT = 'rgb565'
const SAMPLE_STRIDE = 2
const MAX_SAMPLE_FRAMES = 6

const PHASE_STEPS = [
  { value: 1, label: '抽卡' },
  { value: 2, label: '准备' },
  { value: 4, label: '主要1' },
  { value: 8, label: '战斗' },
  { value: 16, label: '主要2' },
  { value: 32, label: '结束' },
] as const

export interface ReplayGifInput {
  deckName: string
  replayName: string
  names: [string, string]
  frames: DuelHistoryFrame[]
}

export interface ReplayGifOptions {
  /** 进度回调，0~100 */
  onProgress?: (percent: number) => void
}

interface ChosenFrame {
  frame: DuelHistoryFrame
  delay: number
}

interface BoardScene {
  input: ReplayGifInput
  frames: ChosenFrame[]
  images: Map<number, HTMLImageElement>
}

/* ---------------------------------------------------------------- */
/* 卡图加载                                                          */
/* ---------------------------------------------------------------- */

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

function collectImageCodes(frames: DuelHistoryFrame[]): number[] {
  const codes = new Set<number>([0])
  const addCard = (card: DuelCardView | null | undefined) => {
    if (!card || card.hidden || !card.code) return
    if (isFaceDown(card.position)) return
    codes.add(card.code)
  }
  const addPlayer = (player: DuelPlayerView) => {
    player.monsters.forEach(addCard)
    player.spells.forEach(addCard)
    addCard(player.fieldZone)
    addCard(player.gy[player.gy.length - 1])
    addCard(player.banished[player.banished.length - 1])
    player.hand.forEach(addCard)
  }
  for (const frame of frames) {
    addPlayer(frame.state.players[0])
    addPlayer(frame.state.players[1])
  }
  return [...codes]
}

async function preloadImages(
  codes: number[],
  onProgress: (percent: number) => void,
): Promise<Map<number, HTMLImageElement>> {
  const images = new Map<number, HTMLImageElement>()
  let cursor = 0
  let done = 0
  const worker = async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= codes.length) return
      const code = codes[index]
      const image = await loadImage(cardImageProxyUrl(code))
      if (image) images.set(code, image)
      done += 1
      onProgress(Math.round((done / codes.length) * 100))
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, codes.length) }, () => worker()))
  return images
}

/* ---------------------------------------------------------------- */
/* 帧挑选                                                            */
/* ---------------------------------------------------------------- */

function frameScore(frames: DuelHistoryFrame[], index: number): number {
  const frame = frames[index]
  const prev = index > 0 ? frames[index - 1] : null
  let score = 0
  if (
    /发动|召唤|特殊召唤|翻转|盖放|抽了|加入手卡|送去墓地|除外|返回|破坏|无效|伤害|回复|支付|获胜|胜利/.test(
      frame.action,
    )
  ) {
    score += 4
  }
  if (/回合|阶段/.test(frame.action)) score += 1
  if (prev) {
    if (
      prev.state.players[0].lp !== frame.state.players[0].lp ||
      prev.state.players[1].lp !== frame.state.players[1].lp
    ) {
      score += 5
    }
    if (frame.state.chain.length > prev.state.chain.length) score += 3
  }
  if (frame.state.finished) score += 10
  return score
}

function frameDelay(frame: DuelHistoryFrame): number {
  if (frame.state.finished) return 1800
  if (/回合|阶段/.test(frame.action)) return 720
  if (/发动|召唤|特殊召唤|翻转|盖放|伤害|无效/.test(frame.action)) return 560
  return 480
}

/** 帧太多时按时间分桶，每桶挑最有看点的一帧，保证关键动作不被均匀抽样丢掉 */
function pickFrames(frames: DuelHistoryFrame[], max: number): ChosenFrame[] {
  if (frames.length <= max) {
    return frames.map((frame) => ({ frame, delay: frameDelay(frame) }))
  }
  const picked = new Set<number>([0, frames.length - 1])
  const inner = frames.length - 2
  const buckets = max - 2
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const start = 1 + Math.floor((bucket * inner) / buckets)
    const end = Math.min(
      frames.length - 1,
      Math.max(start + 1, 1 + Math.floor(((bucket + 1) * inner) / buckets)),
    )
    let best = start
    let bestScore = -1
    for (let index = start; index < end; index += 1) {
      const score = frameScore(frames, index)
      if (score > bestScore) {
        bestScore = score
        best = index
      }
    }
    picked.add(best)
  }
  const indices = [...picked].sort((a, b) => a - b)
  return indices.map((index) => ({ frame: frames[index], delay: frameDelay(frames[index]) }))
}

/* ---------------------------------------------------------------- */
/* 绘制                                                              */
/* ---------------------------------------------------------------- */

function drawBackdrop(ctx: CanvasRenderingContext2D) {
  const bg = ctx.createLinearGradient(0, 0, W * 0.4, H)
  bg.addColorStop(0, '#090705')
  bg.addColorStop(0.45, '#100d09')
  bg.addColorStop(1, '#0a0806')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  const cool = ctx.createRadialGradient(W * 0.1, 40, 0, W * 0.1, 40, W * 0.95)
  cool.addColorStop(0, 'rgba(194, 162, 75, 0.18)')
  cool.addColorStop(0.5, 'rgba(194, 162, 75, 0.04)')
  cool.addColorStop(1, 'rgba(194, 162, 75, 0)')
  ctx.fillStyle = cool
  ctx.fillRect(0, 0, W, H)

  const warm = ctx.createRadialGradient(W * 0.95, H * 0.7, 0, W * 0.95, H * 0.7, W * 0.9)
  warm.addColorStop(0, 'rgba(201, 155, 60, 0.16)')
  warm.addColorStop(0.55, 'rgba(201, 155, 60, 0.03)')
  warm.addColorStop(1, 'rgba(201, 155, 60, 0)')
  ctx.fillStyle = warm
  ctx.fillRect(0, 0, W, H)

  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.02)'
  ctx.lineWidth = 1
  for (let x = 0; x <= W; x += 36) {
    ctx.beginPath()
    ctx.moveTo(x + 0.5, 0)
    ctx.lineTo(x + 0.5, H)
    ctx.stroke()
  }
  for (let y = 0; y <= H; y += 36) {
    ctx.beginPath()
    ctx.moveTo(0, y + 0.5)
    ctx.lineTo(W, y + 0.5)
    ctx.stroke()
  }
  ctx.restore()
}

function drawHeader(ctx: CanvasRenderingContext2D, scene: BoardScene, frame: DuelHistoryFrame) {
  ctx.save()
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'

  const name = scene.input.deckName?.trim() || '未命名卡组'
  ctx.font = `700 18px ${FONT}`
  const title = ctx.createLinearGradient(M, 0, M + 320, 0)
  title.addColorStop(0, '#fdf6e6')
  title.addColorStop(0.55, '#f0dfba')
  title.addColorStop(1, '#c2a24b')
  ctx.fillStyle = title
  ctx.fillText(ellipsize(ctx, name, 330), M, 23)

  ctx.font = `500 10px ${FONT}`
  ctx.fillStyle = 'rgba(190, 174, 148, 0.68)'
  const [me, rival] = scene.input.names
  const subtitle = `${me || '我方'} vs ${rival || '对手'} · ${scene.input.replayName}`
  ctx.fillText(ellipsize(ctx, subtitle, 330), M, 39)

  // 右上角：回合信息
  const state = frame.state
  ctx.textAlign = 'right'
  ctx.font = `600 12px ${FONT}`
  ctx.fillStyle = state.turnPlayer === 0 ? 'rgba(240, 211, 138, 0.95)' : 'rgba(158, 183, 214, 0.92)'
  ctx.fillText(
    `第 ${state.turn} 回合 · ${state.turnPlayer === 0 ? '我方回合' : '对手回合'}`,
    W - M,
    21,
  )
  ctx.textAlign = 'left'

  // 阶段条
  const chipH = 16
  const gap = 4
  const chipY = 29
  let chipX = W - M
  const widths: number[] = []
  ctx.font = `600 9px ${FONT}`
  for (const step of PHASE_STEPS) widths.push(Math.round(ctx.measureText(step.label).width) + 12)
  const totalW = widths.reduce((sum, width) => sum + width, 0) + gap * (PHASE_STEPS.length - 1)
  chipX = W - M - totalW
  PHASE_STEPS.forEach((step, index) => {
    const width = widths[index]
    const active = state.phase === step.value
    roundRect(ctx, chipX, chipY, width, chipH, 4)
    ctx.fillStyle = active ? 'rgba(201, 155, 60, 0.92)' : 'rgba(255, 255, 255, 0.05)'
    ctx.fill()
    ctx.fillStyle = active ? '#1a130a' : 'rgba(190, 174, 148, 0.55)'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(step.label, chipX + width / 2, chipY + chipH / 2 + 0.5)
    chipX += width + gap
  })
  ctx.restore()
}

function drawInfoBar(
  ctx: CanvasRenderingContext2D,
  names: [string, string],
  state: DuelStateView,
  player: 0 | 1,
  y: number,
) {
  const view = state.players[player]
  const mine = player === 0
  const name = mine ? names[0]?.trim() || '我方' : names[1]?.trim() || '对手'
  ctx.save()
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = mine ? 'rgba(240, 211, 138, 0.95)' : 'rgba(158, 183, 214, 0.92)'
  ctx.font = `700 12px ${FONT}`
  ctx.fillText(ellipsize(ctx, name, 180), M + 4, y + INFO_H / 2)

  const nameWidth = Math.min(180, ctx.measureText(ellipsize(ctx, name, 180)).width)
  ctx.font = `700 12px ${MONO}`
  ctx.fillStyle = 'rgba(248, 241, 226, 0.92)'
  ctx.fillText(`LP ${view.lp}`, M + nameWidth + 16, y + INFO_H / 2)

  ctx.textAlign = 'right'
  ctx.font = `500 10px ${FONT}`
  ctx.fillStyle = 'rgba(190, 174, 148, 0.62)'
  const handCount = mine ? view.hand.length : view.handCount
  ctx.fillText(
    `手卡 ${handCount} · 卡组 ${view.deckCount} · 额外 ${view.extraCount} · 墓地 ${view.gy.length} · 除外 ${view.banished.length}`,
    W - M - 4,
    y + INFO_H / 2,
  )
  ctx.restore()
}

function drawEmptySlot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  tone = 'rgba(255, 255, 255, 0.055)',
) {
  roundRect(ctx, x, y, CARD_W, CARD_H, 5)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.018)'
  ctx.fill()
  roundRect(ctx, x + 0.5, y + 0.5, CARD_W - 1, CARD_H - 1, 5)
  ctx.strokeStyle = tone
  ctx.lineWidth = 1
  ctx.stroke()
  if (label) {
    ctx.save()
    ctx.font = `600 9px ${FONT}`
    ctx.fillStyle = 'rgba(190, 174, 148, 0.28)'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, x + CARD_W / 2, y + CARD_H / 2)
    ctx.restore()
  }
}

function drawCard(
  ctx: CanvasRenderingContext2D,
  card: DuelCardView,
  images: Map<number, HTMLImageElement>,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: { hand?: boolean } = {},
) {
  const faceDown = !opts.hand && (card.hidden || isFaceDown(card.position))
  const defense = !faceDown && !opts.hand && !isAttackPosition(card.position)

  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'
  ctx.shadowBlur = 6
  ctx.shadowOffsetY = 2
  roundRect(ctx, x, y, w, h, 5)
  ctx.fillStyle = '#14100b'
  ctx.fill()
  ctx.restore()

  ctx.save()
  roundRect(ctx, x, y, w, h, 5)
  ctx.clip()
  const image = faceDown
    ? images.get(0)
    : card.code
      ? images.get(card.code)
      : undefined
  if (image) {
    if (defense) {
      ctx.save()
      ctx.translate(x + w / 2, y + h / 2)
      ctx.rotate(Math.PI / 2)
      const scale = Math.min(w / h, h / w) * 0.92
      ctx.drawImage(image, (-w * scale) / 2, (-h * scale) / 2, w * scale, h * scale)
      ctx.restore()
    } else {
      ctx.drawImage(image, x, y, w, h)
    }
  } else {
    const grad = ctx.createLinearGradient(x, y, x + w, y + h)
    grad.addColorStop(0, faceDown ? '#1b2433' : '#271e14')
    grad.addColorStop(1, faceDown ? '#0c111a' : '#120e09')
    ctx.fillStyle = grad
    ctx.fillRect(x, y, w, h)
    if (!faceDown) {
      ctx.fillStyle = 'rgba(224, 210, 184, 0.85)'
      ctx.font = `600 9px ${FONT}`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      const lines = wrapLines(ctx, card.name || '未知卡片', w - 8, 3)
      lines.forEach((line, index) => {
        ctx.fillText(
          line,
          x + 4,
          y + h / 2 - ((lines.length - 1) * 11) / 2 + index * 11 + 3,
        )
      })
    }
  }
  ctx.restore()

  roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 5)
  ctx.strokeStyle = faceDown ? 'rgba(150, 170, 200, 0.28)' : 'rgba(240, 211, 138, 0.28)'
  ctx.lineWidth = 1
  ctx.stroke()

  // 超量素材角标
  if (card.materials > 0) {
    ctx.save()
    const cx = x + w - 8
    const cy = y + h - 8
    ctx.beginPath()
    ctx.arc(cx, cy, 7.5, 0, Math.PI * 2)
    ctx.fillStyle = '#0e0b08'
    ctx.fill()
    ctx.strokeStyle = 'rgba(240, 211, 138, 0.85)'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.font = `700 9px ${MONO}`
    ctx.fillStyle = 'rgba(248, 241, 226, 0.95)'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(card.materials), cx, cy + 0.5)
    ctx.restore()
  }
}

function drawBadge(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
  ctx.save()
  ctx.font = `700 9px ${MONO}`
  const width = ctx.measureText(text).width + 8
  roundRect(ctx, x - width, y - 12, width, 14, 4)
  ctx.fillStyle = 'rgba(10, 8, 6, 0.86)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(240, 211, 138, 0.35)'
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.fillStyle = 'rgba(248, 241, 226, 0.92)'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x - width / 2, y - 4.5)
  ctx.restore()
}

function drawPile(
  ctx: CanvasRenderingContext2D,
  card: DuelCardView | null,
  count: number,
  label: string,
  images: Map<number, HTMLImageElement>,
  x: number,
  y: number,
) {
  if (card) {
    drawCard(ctx, card, images, x, y, CARD_W, CARD_H)
  } else {
    drawEmptySlot(ctx, x, y, label)
  }
  ctx.save()
  ctx.font = `600 8px ${FONT}`
  const labelW = ctx.measureText(label).width + 8
  roundRect(ctx, x, y, labelW, 13, 3)
  ctx.fillStyle = 'rgba(10, 8, 6, 0.82)'
  ctx.fill()
  ctx.fillStyle = 'rgba(240, 211, 138, 0.82)'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + 4, y + 7)
  ctx.restore()
  drawBadge(ctx, String(count), x + CARD_W, y + CARD_H)
}

function drawHandRow(
  ctx: CanvasRenderingContext2D,
  scene: BoardScene,
  state: DuelStateView,
  player: 0 | 1,
  y: number,
) {
  const view = state.players[player]
  if (player === 1) {
    const count = view.handCount
    if (!count) return
    const shown = Math.min(HAND_BACK_MAX, count)
    const gap = 3
    const totalW = shown * HAND_BACK_W + (shown - 1) * gap
    const startX = Math.round((W - totalW) / 2)
    const back = scene.images.get(0)
    for (let index = 0; index < shown; index += 1) {
      const x = startX + index * (HAND_BACK_W + gap)
      const cardY = y + 1
      roundRect(ctx, x, cardY, HAND_BACK_W, HAND_BACK_H, 4)
      ctx.fillStyle = '#141a25'
      ctx.fill()
      ctx.save()
      roundRect(ctx, x, cardY, HAND_BACK_W, HAND_BACK_H, 4)
      ctx.clip()
      if (back) ctx.drawImage(back, x, cardY, HAND_BACK_W, HAND_BACK_H)
      ctx.restore()
      roundRect(ctx, x + 0.5, cardY + 0.5, HAND_BACK_W - 1, HAND_BACK_H - 1, 4)
      ctx.strokeStyle = 'rgba(150, 170, 200, 0.25)'
      ctx.lineWidth = 1
      ctx.stroke()
    }
    if (count > shown) {
      ctx.save()
      ctx.font = `600 11px ${MONO}`
      ctx.fillStyle = 'rgba(190, 174, 148, 0.72)'
      ctx.fillText(`+${count - shown}`, startX + totalW + 6, y + 24)
      ctx.restore()
    }
    return
  }

  const hand = view.hand
  if (!hand.length) {
    ctx.save()
    ctx.font = `500 10px ${FONT}`
    ctx.fillStyle = 'rgba(190, 174, 148, 0.36)'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('手卡为空', W / 2, y + 30)
    ctx.restore()
    return
  }
  const shown = Math.min(HAND_MAX, hand.length)
  const gap = 4
  const totalW = shown * HAND_CARD_W + (shown - 1) * gap
  const startX = Math.round((W - totalW) / 2)
  for (let index = 0; index < shown; index += 1) {
    const x = startX + index * (HAND_CARD_W + gap)
    drawCard(ctx, hand[index], scene.images, x, y + 3, HAND_CARD_W, HAND_CARD_H, { hand: true })
  }
  if (hand.length > shown) {
    ctx.save()
    ctx.font = `600 11px ${MONO}`
    ctx.fillStyle = 'rgba(190, 174, 148, 0.72)'
    ctx.fillText(`+${hand.length - shown}`, startX + totalW + 6, y + 34)
    ctx.restore()
  }
}

function drawPlayerField(
  ctx: CanvasRenderingContext2D,
  scene: BoardScene,
  state: DuelStateView,
  player: 0 | 1,
  spellsY: number,
  monstersY: number,
) {
  const view = state.players[player]
  const images = scene.images

  // 场地区
  if (view.fieldZone) {
    drawCard(ctx, view.fieldZone, images, FIELD_X, spellsY, CARD_W, CARD_H)
  } else {
    drawEmptySlot(ctx, FIELD_X, spellsY, '场地')
  }

  // 魔陷区 0-4 + 灵摆区 5-6：灵摆区摆到两端（和决斗盘一致）
  for (let index = 0; index < 7; index += 1) {
    const x = SPELL_ROW_X + index * (CARD_W + CARD_GAP)
    const card = index === 0 ? view.spells[5] : index === 6 ? view.spells[6] : view.spells[index - 1]
    if (card) {
      drawCard(ctx, card, images, x, spellsY, CARD_W, CARD_H)
    } else {
      drawEmptySlot(ctx, x, spellsY, index === 0 || index === 6 ? '灵摆' : '')
    }
  }

  // 墓地和除外（叠着顶卡）
  drawPile(ctx, view.gy[view.gy.length - 1] ?? null, view.gy.length, '墓地', images, PILE_X, spellsY)
  drawPile(
    ctx,
    view.banished[view.banished.length - 1] ?? null,
    view.banished.length,
    '除外',
    images,
    PILE_X + CARD_W + PILE_GAP,
    spellsY,
  )

  // 怪兽区 0-4
  for (let index = 0; index < 5; index += 1) {
    const x = MONSTER_ROW_X + index * (CARD_W + CARD_GAP)
    const card = view.monsters[index]
    if (card) {
      drawCard(ctx, card, images, x, monstersY, CARD_W, CARD_H)
    } else {
      drawEmptySlot(ctx, x, monstersY, '')
    }
  }
}

function drawEmzRow(ctx: CanvasRenderingContext2D, scene: BoardScene, state: DuelStateView) {
  const images = scene.images
  // 额外怪兽区：共 2 格，分属双方怪兽区的 5 / 6 号位
  const mine = state.players[0].monsters
  const foe = state.players[1].monsters
  const cells = [
    foe[5] ?? mine[5] ?? null,
    foe[6] ?? mine[6] ?? null,
  ]
  cells.forEach((card, index) => {
    const x = EMZ_X[index]
    if (card) {
      drawCard(ctx, card, images, x, EMZ_Y, CARD_W, CARD_H)
    } else {
      drawEmptySlot(ctx, x, EMZ_Y, '额外')
    }
  })
  ctx.save()
  ctx.font = `600 9px ${FONT}`
  ctx.fillStyle = 'rgba(190, 174, 148, 0.34)'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.fillText('额外怪兽区', EMZ_X[0] - 8, EMZ_Y + CARD_H / 2)
  ctx.restore()
}

function drawActionBar(ctx: CanvasRenderingContext2D, frame: DuelHistoryFrame, index: number, total: number) {
  const state = frame.state
  ctx.save()
  roundRect(ctx, M, ACTION_Y, W - M * 2, ACTION_H, 10)
  ctx.fillStyle = 'rgba(20, 15, 10, 0.92)'
  ctx.fill()
  roundRect(ctx, M + 0.5, ACTION_Y + 0.5, W - M * 2 - 1, ACTION_H - 1, 10)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)'
  ctx.lineWidth = 1
  ctx.stroke()

  // 左侧动作色条：我方金色 / 对手蓝色 / 系统灰色
  const tone =
    frame.actionPlayer === 0 ? '#c2a24b' : frame.actionPlayer === 1 ? '#7f9fc4' : '#8a7b62'
  const bar = ctx.createLinearGradient(0, ACTION_Y + 10, 0, ACTION_Y + ACTION_H - 10)
  bar.addColorStop(0, tone)
  bar.addColorStop(1, 'rgba(194, 162, 75, 0.08)')
  roundRect(ctx, M + 1, ACTION_Y + 10, 3, ACTION_H - 20, 2)
  ctx.fillStyle = bar
  ctx.fill()

  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.font = `600 9px ${MONO}`
  ctx.fillStyle = 'rgba(194, 162, 75, 0.62)'
  ctx.fillText(`ACTION · ${index + 1}/${total}`, M + 14, ACTION_Y + 16)

  if (state.chain.length) {
    ctx.textAlign = 'right'
    ctx.font = `600 10px ${FONT}`
    ctx.fillStyle = 'rgba(255, 170, 150, 0.78)'
    const chainText = state.chain.map((link) => `C${link.link} ${link.name}`).join(' › ')
    ctx.fillText(ellipsize(ctx, chainText, 300), W - M - 10, ACTION_Y + 16)
    ctx.textAlign = 'left'
  }

  let text = frame.action?.trim() || '决斗开始'
  if (state.finished) {
    text = state.winner === 0 ? `我方获胜 · ${text}` : state.winner === 1 ? `对手获胜 · ${text}` : `对局结束 · ${text}`
  }
  ctx.font = `500 13px ${FONT}`
  ctx.fillStyle = state.finished ? 'rgba(255, 226, 160, 0.95)' : 'rgba(240, 230, 210, 0.92)'
  const lines = wrapLines(ctx, text, W - M * 2 - 28, 2)
  lines.forEach((line, lineIndex) => {
    ctx.fillText(line, M + 14, ACTION_Y + 36 + lineIndex * 18)
  })
  ctx.restore()
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  bg: HTMLCanvasElement,
  scene: BoardScene,
  index: number,
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.drawImage(bg, 0, 0)
  const chosen = scene.frames[index]
  const frame = chosen.frame
  const state = frame.state

  drawHeader(ctx, scene, frame)

  // 对手半场（上方）：信息条 / 手卡背面 / 魔陷区 / 怪兽区
  drawInfoBar(ctx, scene.input.names, state, 1, OPP_INFO_Y)
  drawHandRow(ctx, scene, state, 1, OPP_HAND_Y)
  drawPlayerField(ctx, scene, state, 1, OPP_SPELLS_Y, OPP_MONSTERS_Y)

  // 中间：额外怪兽区
  drawEmzRow(ctx, scene, state)

  // 我方半场（下方）：怪兽区 / 魔陷区 / 手卡 / 信息条
  drawPlayerField(ctx, scene, state, 0, MY_SPELLS_Y, MY_MONSTERS_Y)
  drawHandRow(ctx, scene, state, 0, MY_HAND_Y)
  drawInfoBar(ctx, scene.input.names, state, 0, MY_INFO_Y)

  drawActionBar(ctx, frame, index, scene.frames.length)
}

/* ---------------------------------------------------------------- */
/* 调色板采样                                                        */
/* ---------------------------------------------------------------- */

function buildSamplePixels(
  ctx: CanvasRenderingContext2D,
  bg: HTMLCanvasElement,
  scene: BoardScene,
): Uint8ClampedArray {
  const total = scene.frames.length
  const indices = new Set<number>([0, total - 1])
  for (let i = 1; i < MAX_SAMPLE_FRAMES; i += 1) {
    indices.add(Math.floor((i * (total - 1)) / MAX_SAMPLE_FRAMES))
  }
  const list = [...indices].filter((index) => index >= 0 && index < total).sort((a, b) => a - b)

  const sampleW = Math.ceil(W / SAMPLE_STRIDE)
  const sampleH = Math.ceil(H / SAMPLE_STRIDE)
  const perFrame = sampleW * sampleH * 4
  const out = new Uint8ClampedArray(perFrame * list.length)

  list.forEach((frameIndex, order) => {
    drawFrame(ctx, bg, scene, frameIndex)
    const { data } = ctx.getImageData(0, 0, W, H)
    let cursor = order * perFrame
    for (let y = 0; y < H; y += SAMPLE_STRIDE) {
      for (let x = 0; x < W; x += SAMPLE_STRIDE) {
        const offset = (y * W + x) * 4
        out[cursor] = data[offset]
        out[cursor + 1] = data[offset + 1]
        out[cursor + 2] = data[offset + 2]
        out[cursor + 3] = data[offset + 3]
        cursor += 4
      }
    }
  })
  return out
}

/**
 * 把录像的盘面历史帧渲染成 GIF。
 * 返回 `image/gif` 的 Blob；文件名用 `replayGifFileName()`。
 */
export async function renderReplayGif(
  input: ReplayGifInput,
  options: ReplayGifOptions = {},
): Promise<Blob> {
  if (!input.frames.length) throw new Error('这份录像没有可回放的画面')
  const onProgress = options.onProgress ?? (() => {})

  const chosen = pickFrames(input.frames, MAX_FRAMES)
  const codes = collectImageCodes(chosen.map((item) => item.frame))
  onProgress(2)
  const images = await preloadImages(codes, (percent) => {
    onProgress(2 + Math.round(percent * 0.28))
  })
  onProgress(32)

  const scene: BoardScene = { input, frames: chosen, images }

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('当前浏览器不支持 canvas，无法生成回放动图')

  const bg = document.createElement('canvas')
  bg.width = W
  bg.height = H
  const bgCtx = bg.getContext('2d')
  if (!bgCtx) throw new Error('当前浏览器不支持 canvas，无法生成回放动图')
  drawBackdrop(bgCtx)

  const sampled = buildSamplePixels(ctx, bg, scene)
  const palette = quantize(sampled, PALETTE_COLORS, { format: PALETTE_FORMAT })
  onProgress(44)

  const gif = GIFEncoder()
  const total = scene.frames.length
  for (let index = 0; index < total; index += 1) {
    drawFrame(ctx, bg, scene, index)
    const { data } = ctx.getImageData(0, 0, W, H)
    const indexed = applyPalette(data, palette, PALETTE_FORMAT)
    const isFirst = index === 0
    const isLast = index === total - 1
    gif.writeFrame(indexed, W, H, {
      palette: isFirst ? palette : undefined,
      delay: isFirst ? 1100 : isLast ? Math.max(scene.frames[index].delay, 1600) : scene.frames[index].delay,
      repeat: isFirst ? 0 : undefined,
    })
    if (index % 2 === 0) {
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    }
    onProgress(44 + Math.round(((index + 1) / total) * 54))
  }
  gif.finish()

  const bytes = gif.bytes()
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  onProgress(100)
  return new Blob([buffer], { type: 'image/gif' })
}

/** 回放动图导出用的文件名 */
export function replayGifFileName(deckName: string, replayName: string): string {
  const clean = `${deckName || 'deck'}-${replayName || 'replay'}-录像回放`.replace(/[\\/:*?"<>|]/g, '_')
  return `${clean}.gif`
}
