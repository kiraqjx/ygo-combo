<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import CardDetail from '@/components/CardDetail.vue'
import { cardImageUrl } from '@/lib/cardDb'
import { copyImageToClipboard } from '@/lib/clipboard'
import { downloadBlob } from '@/lib/download'
import { BANLIST_FORMATS, banlistLabel, limitTag, type BanlistFormat } from '@/lib/banlist'
import {
  PREDICTION_TIERS,
  tierMeta,
  type PredictionCard,
  type PredictionTier,
  type PredictionTiers,
} from '@/lib/banPredict'
import {
  banPredictPosterFileName,
  renderBanPredictPoster,
} from '@/lib/banPredictPoster'
import { createFilters, searchCards } from '@/lib/search'
import { toast } from '@/lib/toast'
import { useBanPredictStore } from '@/stores/banPredict'
import { useBanlistStore } from '@/stores/banlist'
import { useCardStore } from '@/stores/cards'
import type { CardData } from '@/types'

const cards = useCardStore()
const banlist = useBanlistStore()
const store = useBanPredictStore()

onMounted(() => {
  void cards.init()
  void banlist.load()
})

onUnmounted(() => {
  window.clearTimeout(timer)
  if (posterUrl.value) URL.revokeObjectURL(posterUrl.value)
})

/* ---------------- 新建 / 切换预测 ---------------- */

const newTitle = ref('')

function switchEnv(format: BanlistFormat) {
  if (store.env === format) return
  store.env = format
  const active = store.current
  toast(active ? `已把「${active.title}」切到 ${banlistLabel(format)} 环境` : `已选择 ${banlistLabel(format)} 环境`)
}

function createPrediction() {
  const title = newTitle.value.trim()
  if (!title) {
    toast('请先填写预测标题', true)
    return
  }
  const created = store.create(title, store.env)
  newTitle.value = ''
  toast(`已新建预测：${created.title}（${banlistLabel(created.env)}）`)
}

function onSelectPrediction(event: Event) {
  store.select((event.target as HTMLSelectElement).value)
}

function deletePrediction() {
  const active = store.current
  if (!active) return
  store.remove(active.id)
  toast(`已删除预测：${active.title}`)
}

const tiersView = computed(() =>
  PREDICTION_TIERS.map((meta) => ({ meta, cards: store.tiers[meta.id] })),
)

function cardName(card: PredictionCard): string {
  return cards.getCard(card.id)?.name || card.name
}

const currentMeta = computed(() => {
  const active = store.current
  return active ? `${banlistLabel(active.env)} 环境 · 已放 ${store.total} 张卡` : ''
})

/* ---------------- 卡片检索 ---------------- */

type FrameFilter = 'all' | 'monster' | 'spell' | 'trap'

const frames: { value: FrameFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'monster', label: '怪兽' },
  { value: 'spell', label: '魔法' },
  { value: 'trap', label: '陷阱' },
]

const keyword = ref('')
const debounced = ref('')
const frame = ref<FrameFilter>('all')
const limit = ref(50)
/** 点击搜索结果时默认加入哪个档位（拖动不受它限制） */
const targetTier = ref<PredictionTier>('ban')

let timer: number | undefined
watch(keyword, (value) => {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    debounced.value = value
    limit.value = 50
  }, 200)
})
watch(frame, () => {
  limit.value = 50
})

const result = computed(() => {
  if (cards.status !== 'ready' && !cards.custom.length) {
    return { items: [] as CardData[], total: 0 }
  }
  const filters = { ...createFilters(), keyword: debounced.value, frame: frame.value }
  return searchCards(cards.cards, filters, limit.value)
})

const targetMeta = computed(() => tierMeta(targetTier.value))

const envLabel = computed(() => banlistLabel(store.env))

/** 搜索列表里的「现行禁卡表」状态（当前预测环境）；不限时显示无限制 */
function currentBanStatus(cardId: number): { text: string; tone: string } {
  if (banlist.status === 'idle' || banlist.status === 'loading') {
    return { text: '现行 载入中…', tone: 'pending' }
  }
  if (banlist.status === 'error') return { text: '现行 不可用', tone: 'pending' }
  const tag = limitTag(banlist.limitOf(cardId, store.env))
  return tag ? { text: `现行 ${tag.text}`, tone: tag.tone } : { text: '现行 无限制', tone: 'free' }
}

function isCurrentBanned(cardId: number): boolean {
  return banlist.status === 'ready' && banlist.limitOf(cardId, store.env) === 0
}

const cardTierMap = computed(() => {
  const map = new Map<number, PredictionTier>()
  for (const meta of PREDICTION_TIERS) {
    for (const card of store.tiers[meta.id]) map.set(card.id, meta.id)
  }
  return map
})

function tierOfCard(cardId: number) {
  const tier = cardTierMap.value.get(cardId)
  return tier ? tierMeta(tier) : null
}

const selectedCard = ref<CardData | null>(null)

function openCard(id: number) {
  if (Date.now() < suppressClickAt) return
  const card = cards.getCard(id)
  if (card) selectedCard.value = card
}

function addToTarget(card: CardData) {
  if (Date.now() < suppressClickAt) return
  if (!store.current) {
    toast('先新建一份禁卡表预测', true)
    return
  }
  const outcome = store.addCard(targetTier.value, { id: card.id, name: card.name })
  toast(outcome.message, !outcome.ok)
}

function removeFromTier(tier: PredictionTier, card: PredictionCard) {
  store.removeCard(tier, card.id)
  toast(`已从「${tierMeta(tier).label}」移除：${cardName(card)}`)
}

function clearTier(tier: PredictionTier) {
  const label = tierMeta(tier).label
  store.clearTier(tier)
  toast(`已清空「${label}」`)
}

/** 一键排序：四行框内按 主卡组怪兽 → 额外卡组怪兽 → 魔法 → 陷阱，同种类按卡号排序 */
function sortPrediction() {
  const outcome = store.sortAll((id) => cards.getCard(id))
  toast(outcome.message, !outcome.ok)
}

/* ---------------- 拖动卡片到四行框 ---------------- */

interface DraggedCard {
  id: number
  name: string
  from: PredictionTier | 'search'
}

const draggedCard = ref<DraggedCard | null>(null)
const dropTier = ref<PredictionTier | null>(null)
/** 拖完松手后有些浏览器还会补一次 click，短暂屏蔽掉，避免拖完又误加/误开详情 */
let suppressClickAt = 0

function startDrag(
  event: DragEvent,
  card: { id: number; name: string },
  from: PredictionTier | 'search',
) {
  draggedCard.value = { id: card.id, name: card.name, from }
  dropTier.value = null
  const transfer = event.dataTransfer
  if (!transfer) return
  transfer.effectAllowed = 'move'
  transfer.setData('text/plain', card.name)
  const image = (event.currentTarget as HTMLElement | null)?.querySelector('img')
  if (image) transfer.setDragImage(image, 24, 34)
}

function onSearchDragStart(event: DragEvent, card: CardData) {
  startDrag(event, { id: card.id, name: card.name }, 'search')
}

function onRowCardDragStart(event: DragEvent, card: PredictionCard, tier: PredictionTier) {
  startDrag(event, card, tier)
}

function onCardDragEnd() {
  draggedCard.value = null
  dropTier.value = null
  suppressClickAt = Date.now() + 220
}

function onRowDragOver(event: DragEvent, tier: PredictionTier) {
  const dragged = draggedCard.value
  if (!dragged) return
  if (dragged.from === tier) {
    if (dropTier.value) dropTier.value = null
    return
  }
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (dropTier.value !== tier) dropTier.value = tier
}

function onRowDragLeave(event: DragEvent, tier: PredictionTier) {
  const panel = event.currentTarget as HTMLElement | null
  const next = event.relatedTarget as Node | null
  if (panel && next && panel.contains(next)) return
  if (dropTier.value === tier) dropTier.value = null
}

function onRowDrop(event: DragEvent, tier: PredictionTier) {
  event.preventDefault()
  const dragged = draggedCard.value
  draggedCard.value = null
  dropTier.value = null
  if (!dragged) return
  if (dragged.from === 'search') {
    const outcome = store.addCard(tier, { id: dragged.id, name: dragged.name })
    toast(outcome.message, !outcome.ok)
    return
  }
  if (dragged.from === tier) return
  const outcome = store.moveCard(dragged.id, dragged.from, tier)
  if (outcome.message) toast(outcome.message, !outcome.ok)
}

/* ---------------- 导出图片 ---------------- */

const posterBusy = ref(false)
const posterPercent = ref(0)
const posterModal = ref(false)
const posterUrl = ref('')
const posterBlob = ref<Blob | null>(null)
const posterCopying = ref(false)
const posterBase = ref('禁卡表预测')

const posterMeta = computed(() => {
  const blob = posterBlob.value
  if (!blob) return ''
  return `${Math.round(blob.size / 1024)} KB · ${blob.type.replace('image/', '').toUpperCase()}`
})

/** 传给导出器的四档卡片：优先用卡库里的最新卡名 */
const posterTiers = computed<PredictionTiers>(() => {
  const active = store.current
  const resolve = (list: PredictionCard[]) =>
    list.map((card) => ({ id: card.id, name: cards.getCard(card.id)?.name || card.name }))
  const tiers = active?.tiers
  if (!tiers) return { ban: [], limited: [], semi: [], free: [] }
  return {
    ban: resolve(tiers.ban),
    limited: resolve(tiers.limited),
    semi: resolve(tiers.semi),
    free: resolve(tiers.free),
  }
})

async function exportPoster() {
  const active = store.current
  if (!active || posterBusy.value) return
  posterBusy.value = true
  posterPercent.value = 0
  try {
    const blob = await renderBanPredictPoster(
      {
        title: active.title,
        env: active.env,
        tiers: posterTiers.value,
      },
      { onProgress: (percent) => (posterPercent.value = percent) },
    )
    if (posterUrl.value) URL.revokeObjectURL(posterUrl.value)
    posterBase.value = active.title || '禁卡表预测'
    posterBlob.value = blob
    posterUrl.value = URL.createObjectURL(blob)
    posterModal.value = true
  } catch (error) {
    toast(error instanceof Error ? error.message : '导出禁卡表预测图失败', true)
  } finally {
    posterBusy.value = false
    posterPercent.value = 0
  }
}

function closePoster() {
  posterModal.value = false
  if (posterUrl.value) {
    URL.revokeObjectURL(posterUrl.value)
    posterUrl.value = ''
  }
  posterBlob.value = null
}

function downloadPoster() {
  const blob = posterBlob.value
  if (!blob) return
  downloadBlob(blob, banPredictPosterFileName(posterBase.value, blob))
  toast(`已保存禁卡表预测图（${Math.round(blob.size / 1024)} KB）`)
}

async function copyPoster() {
  const blob = posterBlob.value
  if (!blob || posterCopying.value) return
  posterCopying.value = true
  try {
    await copyImageToClipboard(blob)
    toast('已复制到剪贴板，去微信直接粘贴发送')
  } catch (error) {
    toast(error instanceof Error ? error.message : '复制失败，请改用下载', true)
  } finally {
    posterCopying.value = false
  }
}
</script>

<template>
  <div class="page ban-predict">
    <header class="bp-head">
      <div>
        <h1 class="page-title">禁卡表预测</h1>
        <p class="inline-note">
          选择环境并新建一份预测，把卡片拖进 禁止 / 限制 / 准限制 / 无限制 四行框，最后可以导出一张带标题的预测图。
        </p>
      </div>
    </header>

    <div class="search-bar bp-toolbar">
      <span class="bp-tool-label">环境</span>
      <div class="seg" role="group" aria-label="禁卡表环境">
        <button
          v-for="item in BANLIST_FORMATS"
          :key="item.id"
          :class="{ on: store.env === item.id }"
          :title="store.current ? `把当前预测切到 ${item.label} 环境` : `新建预测使用 ${item.label} 环境`"
          @click="switchEnv(item.id)"
        >
          {{ item.label }}
        </button>
      </div>

      <input
        v-model="newTitle"
        class="input bp-title-input"
        placeholder="预测标题，例如：2027.1 OCG 禁卡表预测"
        spellcheck="false"
        @keydown.enter.prevent="createPrediction"
      />
      <button class="btn primary" title="用上面的环境和标题新建一份禁卡表预测" @click="createPrediction">
        ＋ 新建预测
      </button>

      <span class="grow" />

      <template v-if="store.predictions.length">
        <select class="input bp-select" :value="store.current?.id || ''" @change="onSelectPrediction">
          <option v-for="item in store.predictions" :key="item.id" :value="item.id">
            {{ banlistLabel(item.env) }} · {{ item.title }}
          </option>
        </select>
        <button class="btn sm ghost" @click="deletePrediction">删除</button>
        <button
          class="btn sm ghost"
          title="四行框内按 主卡组怪兽 → 额外卡组怪兽（融合→同调→超量→连接）→ 魔法 → 陷阱 排序，同种类按卡号从小到大"
          :disabled="!store.total"
          @click="sortPrediction"
        >
          一键排序
        </button>
        <button
          class="btn sm primary"
          title="把当前预测导出为图片（标题 + 四行框）"
          :disabled="posterBusy"
          @click="exportPoster"
        >
          {{ posterBusy ? `生成中 ${posterPercent}%` : '导出图片' }}
        </button>
      </template>
    </div>

    <div v-if="!store.current" class="panel bp-empty">
      <div class="bp-empty-title">还没有禁卡表预测</div>
      <p class="inline-note">
        先在上方选择环境、填写标题并点「新建预测」。新建后会出现禁止 / 限制 / 准限制 / 无限制四行框，右侧是卡片检索，把卡片拖到对应行里即可。
      </p>
    </div>

    <div v-else class="bp-layout">
      <div class="bp-main">
        <div class="bp-current">
          <div class="bp-current-title">{{ store.current.title }}</div>
          <div class="inline-note">{{ currentMeta }}</div>
        </div>

        <section
          v-for="tier in tiersView"
          :key="tier.meta.id"
          class="panel bp-row"
          :class="{
            'is-drop-target': dropTier === tier.meta.id,
            'is-drop-source': draggedCard?.from === tier.meta.id,
          }"
          :style="{ '--tier-accent': tier.meta.accent } as Record<string, string>"
          @dragover="onRowDragOver($event, tier.meta.id)"
          @dragleave="onRowDragLeave($event, tier.meta.id)"
          @drop="onRowDrop($event, tier.meta.id)"
        >
          <div class="bp-row-head">
            <span class="bp-row-marker" aria-hidden="true" />
            <span class="bp-row-title">{{ tier.meta.label }}</span>
            <span class="bp-row-hint">{{ tier.meta.hint }}</span>
            <span class="bp-row-count">{{ tier.cards.length }} 张</span>
            <button
              class="btn xs ghost"
              :disabled="!tier.cards.length"
              @click="clearTier(tier.meta.id)"
            >
              清空
            </button>
          </div>

          <div class="bp-row-body">
            <div v-if="tier.cards.length" class="bp-card-grid">
              <div
                v-for="card in tier.cards"
                :key="card.id"
                class="bp-card"
                :class="{
                  'is-dragging': draggedCard?.id === card.id && draggedCard?.from === tier.meta.id,
                }"
                draggable="true"
                role="button"
                tabindex="0"
                :title="`${cardName(card)} · 拖动到别的行 · 点击查看详情 · 右键移除`"
                @click="openCard(card.id)"
                @keydown.enter.prevent="openCard(card.id)"
                @contextmenu.prevent="removeFromTier(tier.meta.id, card)"
                @dragstart="onRowCardDragStart($event, card, tier.meta.id)"
                @dragend="onCardDragEnd"
              >
                <img :src="cardImageUrl(card.id)" :alt="cardName(card)" loading="lazy" draggable="false" />
                <span class="bp-card-name">{{ cardName(card) }}</span>
                <button
                  class="bp-card-remove"
                  type="button"
                  title="从这个框移除"
                  @click.stop="removeFromTier(tier.meta.id, card)"
                >
                  ×
                </button>
              </div>
            </div>
            <div v-else class="bp-row-empty">
              把右侧卡片拖到这里，或点击右侧卡片加入「{{ tier.meta.label }}」
            </div>
          </div>
        </section>
      </div>

      <aside class="panel deck-search bp-search">
        <div class="panel-head">
          <span class="panel-title">卡片检索</span>
          <span class="mono mute" style="font-size: 11px">
            {{ envLabel }} 现行 ·
            {{ cards.status === 'ready' ? `${result.total} 张` : '卡库载入中' }}
          </span>
        </div>
        <div class="deck-search-body">
          <input
            v-model="keyword"
            class="input"
            placeholder="搜索卡名 / 效果文本"
            spellcheck="false"
          />
          <div class="seg" style="width: 100%">
            <button
              v-for="f in frames"
              :key="f.value"
              style="flex: 1"
              :class="{ on: frame === f.value }"
              @click="frame = f.value"
            >
              {{ f.label }}
            </button>
          </div>

          <div class="bp-target">
            <span class="bp-target-label">点卡加入</span>
            <div class="seg bp-target-seg">
              <button
                v-for="meta in PREDICTION_TIERS"
                :key="meta.id"
                :class="{ on: targetTier === meta.id }"
                :title="`点击搜索结果时加入「${meta.label}」`"
                :style="targetTier === meta.id ? { color: meta.accent } : undefined"
                @click="targetTier = meta.id"
              >
                {{ meta.short }}
              </button>
            </div>
          </div>

          <div class="deck-result-list">
            <div
              v-for="c in result.items"
              :key="c.id"
              class="deck-result bp-result"
              :class="{
                'is-dragging': draggedCard?.id === c.id && draggedCard?.from === 'search',
                'is-banned': isCurrentBanned(c.id),
              }"
              draggable="true"
              :title="`${c.name} · 点击加入「${targetMeta.label}」，或拖到左侧任意一行`"
              @click="addToTarget(c)"
              @dragstart="onSearchDragStart($event, c)"
              @dragend="onCardDragEnd"
            >
              <img
                :src="cardImageUrl(c.id)"
                :alt="c.name"
                loading="lazy"
                draggable="false"
                @click.stop="openCard(c.id)"
              />
              <div class="bp-result-main">
                <span class="deck-result-name">{{ c.name }}</span>
                <div class="bp-result-meta">
                  <span class="bp-limit-chip" :class="currentBanStatus(c.id).tone">
                    {{ currentBanStatus(c.id).text }}
                  </span>
                  <span
                    v-if="tierOfCard(c.id)"
                    class="bp-result-tier"
                    :style="{ color: tierOfCard(c.id)!.accent }"
                  >
                    预测 {{ tierOfCard(c.id)!.label }}
                  </span>
                </div>
              </div>
              <span class="deck-result-plus">＋</span>
            </div>

            <div v-if="cards.status === 'loading' && !result.items.length" class="deck-empty">
              {{ cards.progress.message }}
            </div>
            <div v-else-if="cards.status === 'error'" class="deck-empty">
              {{ cards.error }}
              <button class="btn xs primary" style="margin-top: 10px" @click="cards.init(true)">
                重试
              </button>
            </div>
            <div v-else-if="!result.items.length" class="deck-empty">没有符合条件的卡片</div>
          </div>

          <button
            v-if="result.items.length < result.total"
            class="btn ghost sm"
            style="width: 100%"
            @click="limit += 60"
          >
            加载更多（{{ result.total - result.items.length }}）
          </button>
          <div class="inline-note">
            拖动卡片到左侧对应行 · 点击卡片加入「{{ targetMeta.label }}」 · 点卡图查看详情。
            「现行」为 {{ envLabel }} 当前禁卡表状态，「预测」是这张卡在下方预测里所在的档位。
          </div>
        </div>
      </aside>
    </div>

    <div v-if="posterModal" class="overlay center" @click.self="closePoster">
      <div class="modal poster-modal">
        <div class="modal-head">
          <div>
            <div style="font-size: 14px; font-weight: 600">禁卡表预测图</div>
            <div class="inline-note">{{ posterMeta }} · 复制后可直接粘进微信</div>
          </div>
          <button class="icon-btn" aria-label="关闭" @click="closePoster">✕</button>
        </div>
        <div class="modal-body poster-body">
          <div class="poster-preview">
            <img v-if="posterUrl" :src="posterUrl" alt="禁卡表预测图预览" />
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn ghost" @click="closePoster">关闭</button>
          <button class="btn" @click="downloadPoster">下载图片</button>
          <button class="btn primary" :disabled="posterCopying" @click="copyPoster">
            {{ posterCopying ? '复制中…' : '复制到剪贴板' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="selectedCard" class="card-detail-layer" @click.self="selectedCard = null">
      <CardDetail :card="selectedCard" @close="selectedCard = null" />
    </div>
  </div>
</template>
