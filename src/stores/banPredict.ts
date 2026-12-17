import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { uid } from '@/lib/infer'
import { DEFAULT_BANLIST_FORMAT, isBanlistFormat, type BanlistFormat } from '@/lib/banlist'
import {
  PREDICTION_TIER_IDS,
  emptyTiers,
  tierMeta,
  type BanPrediction,
  type PredictionCard,
  type PredictionTier,
  type PredictionTiers,
} from '@/lib/banPredict'
import { isExtraDeckCard } from '@/stores/deck'
import type { CardData } from '@/types'

/**
 * 禁卡表预测：多份预测存 localStorage（`ygo-ban-predict-v1`）。
 *
 * 一张卡只能出现在一个档位里：从搜索栏加到某档、或拖到另一档时会自动从原档位移走。
 * 卡名存一份在卡片里（卡库还没就绪时也能显示），界面优先用卡库里的最新名字。
 */
const STORAGE_KEY = 'ygo-ban-predict-v1'

interface StoredState {
  predictions: BanPrediction[]
  currentId: string
  lastEnv: BanlistFormat
}

function normalizeCard(value: unknown): PredictionCard | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = Number(raw.id)
  if (!Number.isFinite(id) || id <= 0) return null
  const name = String(raw.name ?? '').trim() || `#${id}`
  return { id, name }
}

function normalizeTiers(value: unknown): PredictionTiers {
  const tiers = emptyTiers()
  if (!value || typeof value !== 'object') return tiers
  const raw = value as Record<string, unknown>
  for (const tier of PREDICTION_TIER_IDS) {
    const list = raw[tier]
    if (!Array.isArray(list)) continue
    const seen = new Set<number>()
    for (const item of list) {
      const card = normalizeCard(item)
      if (!card || seen.has(card.id)) continue
      seen.add(card.id)
      tiers[tier].push(card)
    }
  }
  return tiers
}

function normalizePrediction(value: unknown): BanPrediction | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = String(raw.id ?? '').trim()
  if (!id) return null
  const title = String(raw.title ?? '').trim() || '未命名预测'
  const env: BanlistFormat = isBanlistFormat(raw.env) ? raw.env : DEFAULT_BANLIST_FORMAT
  const createdAt = Number(raw.createdAt) || Date.now()
  const updatedAt = Number(raw.updatedAt) || createdAt
  return { id, title, env, tiers: normalizeTiers(raw.tiers), createdAt, updatedAt }
}

function readStored(): StoredState {
  const fallback: StoredState = {
    predictions: [],
    currentId: '',
    lastEnv: DEFAULT_BANLIST_FORMAT,
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const predictions: BanPrediction[] = []
    const known = new Set<string>()
    if (Array.isArray(parsed.predictions)) {
      for (const item of parsed.predictions) {
        const prediction = normalizePrediction(item)
        if (!prediction || known.has(prediction.id)) continue
        known.add(prediction.id)
        predictions.push(prediction)
      }
    }
    const currentId =
      typeof parsed.currentId === 'string' && known.has(parsed.currentId)
        ? parsed.currentId
        : predictions[0]?.id || ''
    const lastEnv: BanlistFormat = isBanlistFormat(parsed.lastEnv)
      ? parsed.lastEnv
      : DEFAULT_BANLIST_FORMAT
    return { predictions, currentId, lastEnv }
  } catch {
    return fallback
  }
}

export interface PredictionOutcome {
  ok: boolean
  message: string
}

export const useBanPredictStore = defineStore('banPredict', () => {
  const initial = readStored()
  const predictions = ref<BanPrediction[]>(initial.predictions)
  const currentId = ref(initial.currentId)
  const lastEnv = ref<BanlistFormat>(initial.lastEnv)

  function persist() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          predictions: predictions.value,
          currentId: currentId.value,
          lastEnv: lastEnv.value,
        }),
      )
    } catch {
      /* 存储空间不足时忽略 */
    }
  }

  persist()

  const current = computed(
    () => predictions.value.find((item) => item.id === currentId.value) || predictions.value[0] || null,
  )

  /** 当前预测的环境；没有预测时是「新建预测」将要使用的环境 */
  const env = computed<BanlistFormat>({
    get: () => current.value?.env ?? lastEnv.value,
    set: (value) => {
      if (!isBanlistFormat(value)) return
      lastEnv.value = value
      const active = current.value
      if (active && active.env !== value) {
        active.env = value
        active.updatedAt = Date.now()
      }
      persist()
    },
  })

  const tiers = computed<PredictionTiers>(() => current.value?.tiers ?? emptyTiers())
  const total = computed(() => PREDICTION_TIER_IDS.reduce((sum, key) => sum + tiers.value[key].length, 0))

  function touch(target: BanPrediction) {
    target.updatedAt = Date.now()
    persist()
  }

  function select(id: string) {
    if (!predictions.value.some((item) => item.id === id)) return
    currentId.value = id
    persist()
  }

  function create(title: string, format: BanlistFormat): BanPrediction {
    const now = Date.now()
    const item: BanPrediction = {
      id: uid(),
      title: title.trim() || '未命名预测',
      env: isBanlistFormat(format) ? format : DEFAULT_BANLIST_FORMAT,
      tiers: emptyTiers(),
      createdAt: now,
      updatedAt: now,
    }
    predictions.value.unshift(item)
    currentId.value = item.id
    lastEnv.value = item.env
    persist()
    return item
  }

  function remove(id = currentId.value) {
    const index = predictions.value.findIndex((item) => item.id === id)
    if (index < 0) return null
    const [removed] = predictions.value.splice(index, 1)
    if (currentId.value === removed.id) {
      currentId.value = predictions.value[Math.min(index, predictions.value.length - 1)]?.id || ''
    }
    persist()
    return removed
  }

  /** 某张卡当前所在的档位（不在任何档位返回 null） */
  function tierOfCard(cardId: number): PredictionTier | null {
    const active = current.value
    if (!active) return null
    for (const tier of PREDICTION_TIER_IDS) {
      if (active.tiers[tier].some((card) => card.id === cardId)) return tier
    }
    return null
  }

  function addCard(tier: PredictionTier, card: PredictionCard): PredictionOutcome {
    const active = current.value
    if (!active) return { ok: false, message: '先新建一份禁卡表预测' }
    const existing = tierOfCard(card.id)
    const targetLabel = tierMeta(tier).label
    if (existing === tier) {
      return { ok: false, message: `「${card.name}」已经在「${targetLabel}」里` }
    }
    if (existing) {
      active.tiers[existing] = active.tiers[existing].filter((item) => item.id !== card.id)
    }
    active.tiers[tier].push({ id: card.id, name: card.name })
    touch(active)
    return {
      ok: true,
      message: existing
        ? `「${card.name}」已从「${tierMeta(existing).label}」移到「${targetLabel}」`
        : `已加入「${targetLabel}」：${card.name}`,
    }
  }

  function moveCard(cardId: number, from: PredictionTier, to: PredictionTier): PredictionOutcome {
    const active = current.value
    if (!active) return { ok: false, message: '先新建一份禁卡表预测' }
    if (from === to) return { ok: false, message: '' }
    const card = active.tiers[from].find((item) => item.id === cardId)
    if (!card) return { ok: false, message: '找不到要移动的卡' }
    active.tiers[from] = active.tiers[from].filter((item) => item.id !== cardId)
    active.tiers[to].push(card)
    touch(active)
    return { ok: true, message: `「${card.name}」已移到「${tierMeta(to).label}」` }
  }

  function removeCard(tier: PredictionTier, cardId: number): PredictionCard | null {
    const active = current.value
    if (!active) return null
    const index = active.tiers[tier].findIndex((item) => item.id === cardId)
    if (index < 0) return null
    const [removed] = active.tiers[tier].splice(index, 1)
    touch(active)
    return removed
  }

  function clearTier(tier: PredictionTier) {
    const active = current.value
    if (!active || !active.tiers[tier].length) return
    active.tiers[tier] = []
    touch(active)
  }

  /**
   * 一键排序：四个档位里都按
   * 主卡组怪兽 → 额外卡组怪兽（融合 → 同调 → 超量 → 连接）→ 魔法 → 陷阱，
   * 同种类按卡号从小到大。
   */
  const EXTRA_KIND_ORDER = ['融合', '同调', '超量', '连接']
  /** 卡库查不到卡种时排到末尾（同组内仍按卡号） */
  const UNKNOWN_RANK = 99

  function sortRank(card: CardData | undefined): number {
    if (!card) return UNKNOWN_RANK
    if (card.frame === 'monster') {
      if (!isExtraDeckCard(card)) return 0
      const index = EXTRA_KIND_ORDER.findIndex((kind) => card.kinds.includes(kind))
      return index < 0 ? UNKNOWN_RANK : 10 + index
    }
    if (card.frame === 'spell') return 20
    if (card.frame === 'trap') return 30
    return UNKNOWN_RANK
  }

  function sortAll(resolve: (id: number) => CardData | undefined): PredictionOutcome {
    const active = current.value
    if (!active) return { ok: false, message: '请先新建一份禁卡表预测' }

    const plans: { list: PredictionCard[]; next: PredictionCard[] }[] = []
    let known = 0
    for (const tier of PREDICTION_TIER_IDS) {
      const list = active.tiers[tier]
      if (list.length < 2) continue
      const next = list
        .map((card) => {
          const rank = sortRank(resolve(card.id))
          if (rank !== UNKNOWN_RANK) known += 1
          return { card, rank }
        })
        .sort((a, b) => a.rank - b.rank || a.card.id - b.card.id)
        .map((item) => item.card)
      plans.push({ list, next })
    }

    if (!plans.length) return { ok: true, message: '当前没有需要排序的卡片' }
    if (!known) return { ok: false, message: '卡库还没就绪，暂时无法按种类排序' }

    let changed = false
    for (const { list, next } of plans) {
      if (next.every((card, index) => card === list[index])) continue
      list.splice(0, list.length, ...next)
      changed = true
    }

    if (!changed) return { ok: true, message: '已经是按种类和卡号排好的顺序' }
    touch(active)
    return {
      ok: true,
      message: '已排序：主卡组怪兽 → 额外卡组怪兽 → 魔法 → 陷阱；同种类按卡号排序',
    }
  }

  return {
    predictions,
    currentId,
    current,
    env,
    tiers,
    total,
    select,
    create,
    remove,
    tierOfCard,
    addCard,
    moveCard,
    removeCard,
    clearTier,
    sortAll,
  }
})
