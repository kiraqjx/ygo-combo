import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type { CardData, DeckEntry, FrameType } from '@/types'
import { uid } from '@/lib/infer'
import { blankPlan, clonePlan, normalizePlan, type RateClause, type RatePlan } from '@/lib/rates'
import {
  DEFAULT_BANLIST_FORMAT,
  banlistLabel,
  isBanlistFormat,
  limitTag,
  type BanlistFormat,
  type CardLimit,
} from '@/lib/banlist'
import { useBanlistStore } from '@/stores/banlist'

export type DeckSection = 'main' | 'extra' | 'side'

export interface DeckSectionMeta {
  id: DeckSection
  label: string
  limit: number
}

/** 主卡组 60、额外卡组 15、副卡组 15 */
export const DECK_SECTIONS: DeckSectionMeta[] = [
  { id: 'main', label: '主卡组', limit: 60 },
  { id: 'extra', label: '额外卡组', limit: 15 },
  { id: 'side', label: '副卡组', limit: 15 },
]

export const DECK_LIMITS: Record<DeckSection, number> = { main: 60, extra: 15, side: 15 }

/** 同名卡在三个区域合计最多 3 张 */
export const MAX_COPIES = 3

const EXTRA_KINDS = ['融合', '同调', '超量', '连接']
const STORAGE_KEY = 'ygo-deck-builder-v2'
/** 旧版只存单套卡组 */
const LEGACY_KEY = 'ygo-deck-builder-v1'
const DEFAULT_NAME = '我的卡组'
/** 占位卡名：卡库未就绪 / 卡号未收录时用 `#卡号` 顶着 */
const PLACEHOLDER_NAME = /^#\d+$/

/** 启动率配置：一组启动卡（1-5 张），组与组之间是或关系 */
export interface StarterGroup {
  id: string
  cards: number[]
}

/** 每组启动卡最多选 5 张 */
export const MAX_STARTER_CARDS = 5

export interface SavedDeck {
  id: string
  name: string
  main: DeckEntry[]
  extra: DeckEntry[]
  side: DeckEntry[]
  starters: StarterGroup[]
  /** 启动率页面的配置：启动条件 + 抽滤效果 */
  plan: RatePlan
  /** 构建时适用的禁卡表环境（TCG / OCG），老卡组缺省 OCG */
  env: BanlistFormat
  updatedAt: number
}

/** 卡组里不符合当前禁卡表的一条：一张卡可能同时超出主 / 副卡组的合计张数 */
export interface BanlistViolation {
  id: number
  name: string
  count: number
  limit: CardLimit
  sections: DeckSection[]
}

interface StoredState {
  decks: SavedDeck[]
  currentId: string
}

/** 融合 / 同调 / 超量 / 连接 怪兽默认进额外卡组 */
export function isExtraDeckCard(card: CardData): boolean {
  return card.frame === 'monster' && card.kinds.some((kind) => EXTRA_KINDS.includes(kind))
}

function normalizeEntries(value: unknown): DeckEntry[] {
  if (!Array.isArray(value)) return []
  const out: DeckEntry[] = []
  for (const item of value as Partial<DeckEntry>[]) {
    const id = Number(item?.id)
    const name = String(item?.name || '')
    const count = Math.max(1, Math.floor(Number(item?.count) || 1))
    if (id > 0 && name) out.push({ id, name, count })
  }
  return out
}

function normalizeStarters(value: unknown): StarterGroup[] {
  if (!Array.isArray(value)) return []
  const out: StarterGroup[] = []
  for (const item of value as Partial<StarterGroup>[]) {
    const cards = Array.isArray(item?.cards)
      ? [...new Set((item.cards as unknown[]).map((id) => Number(id)).filter((id) => id > 0))].slice(
          0,
          MAX_STARTER_CARDS,
        )
      : []
    out.push({ id: String(item?.id || uid()), cards })
  }
  return out
}

function blankDeck(name = DEFAULT_NAME, env: BanlistFormat = DEFAULT_BANLIST_FORMAT): SavedDeck {
  return {
    id: uid(),
    name,
    main: [],
    extra: [],
    side: [],
    starters: [],
    plan: blankPlan(),
    env,
    updatedAt: Date.now(),
  }
}

function normalizeDeck(raw: Partial<SavedDeck>, fallbackName = DEFAULT_NAME): SavedDeck {
  return {
    id: String(raw.id || uid()),
    name: String(raw.name || fallbackName),
    main: normalizeEntries(raw.main),
    extra: normalizeEntries(raw.extra),
    side: normalizeEntries(raw.side),
    starters: normalizeStarters(raw.starters),
    plan: normalizePlan(raw.plan),
    env: isBanlistFormat(raw.env) ? raw.env : DEFAULT_BANLIST_FORMAT,
    updatedAt: Number(raw.updatedAt || Date.now()),
  }
}

function readStored(): StoredState {
  // 新版：多套卡组
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const data = JSON.parse(raw) as Partial<StoredState>
      const decks = Array.isArray(data.decks)
        ? data.decks.map((item) => normalizeDeck(item as Partial<SavedDeck>))
        : []
      if (decks.length) {
        const currentId = decks.some((deck) => deck.id === data.currentId)
          ? String(data.currentId)
          : decks[0].id
        return { decks, currentId }
      }
    }
  } catch {
    /* 数据损坏时退回默认 */
  }

  // 旧版：单套卡组，迁移成第一套
  try {
    const raw = localStorage.getItem(LEGACY_KEY)
    if (raw) {
      const deck = normalizeDeck(JSON.parse(raw) as Partial<SavedDeck>, DEFAULT_NAME)
      return { decks: [deck], currentId: deck.id }
    }
  } catch {
    /* 忽略 */
  }

  const deck = blankDeck()
  return { decks: [deck], currentId: deck.id }
}

export interface DeckActionResult {
  ok: boolean
  message: string
}

export const useDeckStore = defineStore('deck', () => {
  const initial = readStored()

  const decks = ref<SavedDeck[]>(initial.decks)
  const currentDeckId = ref(initial.currentId)

  function persist(value: StoredState) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
    } catch {
      /* 存储空间不足时忽略 */
    }
  }

  // 首次读取（含旧版单卡组迁移）后立刻落库，避免每次进页面都重新生成 id
  persist({ decks: decks.value, currentId: currentDeckId.value })

  const current = computed(
    () => decks.value.find((deck) => deck.id === currentDeckId.value) || decks.value[0] || null,
  )

  const banlist = useBanlistStore()

  /** 当前卡组适用的禁卡表环境（可写，用于顶部切换） */
  const env = computed<BanlistFormat>({
    get: () => current.value?.env ?? DEFAULT_BANLIST_FORMAT,
    set: (value: BanlistFormat) => {
      if (!current.value || !isBanlistFormat(value) || current.value.env === value) return
      current.value.env = value
      touch()
    },
  })

  /** 当前卡组名称（可写，用于重命名） */
  const name = computed({
    get: () => current.value?.name ?? '',
    set: (value: string) => {
      if (!current.value) return
      current.value.name = value
      touch()
    },
  })

  const lists = computed<Record<DeckSection, DeckEntry[]>>(() => ({
    main: current.value?.main || [],
    extra: current.value?.extra || [],
    side: current.value?.side || [],
  }))

  const counts = computed<Record<DeckSection, number>>(() => {
    const deck = current.value
    const sum = (list?: DeckEntry[]) => (list || []).reduce((total, entry) => total + entry.count, 0)
    return { main: sum(deck?.main), extra: sum(deck?.extra), side: sum(deck?.side) }
  })

  const total = computed(() => counts.value.main + counts.value.extra + counts.value.side)

  /** 卡号 → 三个区域合计张数 */
  const copyIndex = computed(() => {
    const map = new Map<number, number>()
    for (const list of [lists.value.main, lists.value.extra, lists.value.side]) {
      for (const entry of list) map.set(entry.id, (map.get(entry.id) || 0) + entry.count)
    }
    return map
  })

  function copiesOf(id: number): number {
    return copyIndex.value.get(id) || 0
  }

  function totalOf(deck: SavedDeck): number {
    return [...deck.main, ...deck.extra, ...deck.side].reduce((sum, entry) => sum + entry.count, 0)
  }

  /* ---- 禁卡表 ---- */

  /** 当前环境下这张卡允许放几张（禁卡表没载入时一律无限制） */
  function limitOf(id: number): CardLimit {
    return banlist.limitOf(id, env.value)
  }

  /** 搜索列表 / 卡组卡片上的角标；无限制返回 null */
  function limitTagOf(id: number) {
    if (!banlist.ready) return null
    return limitTag(banlist.limitOf(id, env.value))
  }

  /** 三区合计后超过当前环境允许张数的卡 */
  const violations = computed<BanlistViolation[]>(() => {
    const deck = current.value
    if (!deck || !banlist.ready) return []

    const names = new Map<number, string>()
    const sectionsOf = new Map<number, DeckSection[]>()
    for (const section of DECK_SECTIONS) {
      for (const entry of deck[section.id]) {
        if (!names.has(entry.id)) names.set(entry.id, entry.name)
        const hit = sectionsOf.get(entry.id)
        if (!hit) sectionsOf.set(entry.id, [section.id])
        else if (!hit.includes(section.id)) hit.push(section.id)
      }
    }

    const out: BanlistViolation[] = []
    for (const [id, count] of copyIndex.value) {
      const limit = banlist.limitOf(id, deck.env)
      if (count <= limit) continue
      out.push({
        id,
        name: names.get(id) || `#${id}`,
        count,
        limit,
        sections: sectionsOf.get(id) || [],
      })
    }
    return out.sort((a, b) => a.limit - b.limit || a.name.localeCompare(b.name, 'zh-Hans-CN'))
  })

  const violationIndex = computed(() => new Map(violations.value.map((item) => [item.id, item])))

  function violationOf(id: number): BanlistViolation | undefined {
    return violationIndex.value.get(id)
  }

  /**
   * 把违规条目裁到当前环境允许的张数（禁卡整条删掉）。
   * 按 主 → 额 → 副 的顺序保留，先放进来的区域优先留下。
   */
  function enforceBanlist(): DeckActionResult {
    const deck = current.value
    if (!deck) return { ok: false, message: '请先新建一套卡组' }
    if (!banlist.ready) return { ok: false, message: '禁卡表还没载入，稍后再试' }
    if (!violations.value.length) return { ok: true, message: '当前卡组没有违规卡片' }

    let removed = 0
    const kept = new Map<number, number>()
    for (const section of DECK_SECTIONS) {
      const list = deck[section.id]
      for (let index = 0; index < list.length; ) {
        const entry = list[index]
        const room = Math.max(0, banlist.limitOf(entry.id, deck.env) - (kept.get(entry.id) || 0))
        if (room <= 0) {
          removed += entry.count
          list.splice(index, 1)
          continue
        }
        if (entry.count > room) {
          removed += entry.count - room
          entry.count = room
        }
        kept.set(entry.id, (kept.get(entry.id) || 0) + entry.count)
        index += 1
      }
    }

    if (removed) touch()
    return {
      ok: true,
      message: removed
        ? `已按 ${banlistLabel(deck.env)} 禁卡表移除 ${removed} 张违规卡片`
        : '当前卡组没有违规卡片',
    }
  }

  function sectionLabel(section: DeckSection): string {
    return DECK_SECTIONS.find((item) => item.id === section)?.label || ''
  }

  function touch() {
    if (current.value) current.value.updatedAt = Date.now()
  }

  function uniqueName(base: string): string {
    const names = new Set(decks.value.map((deck) => deck.name))
    if (!names.has(base)) return base
    let index = 2
    while (names.has(`${base} ${index}`)) index += 1
    return `${base} ${index}`
  }

  /* ---- 卡组管理 ---- */

  function select(id: string) {
    if (decks.value.some((deck) => deck.id === id)) currentDeckId.value = id
  }

  function create(name?: string): SavedDeck {
    // 新卡组沿用当前正在编辑的环境（用户在 TCG 环境里新建，多半还是 TCG）
    const deck = blankDeck(uniqueName(name?.trim() || '未命名卡组'), env.value)
    decks.value.unshift(deck)
    currentDeckId.value = deck.id
    return deck
  }

  function duplicate(id = currentDeckId.value): SavedDeck | null {
    const source = decks.value.find((deck) => deck.id === id)
    if (!source) return null
    const copy: SavedDeck = {
      id: uid(),
      name: uniqueName(`${source.name} 副本`),
      main: source.main.map((entry) => ({ ...entry })),
      extra: source.extra.map((entry) => ({ ...entry })),
      side: source.side.map((entry) => ({ ...entry })),
      starters: source.starters.map((group) => ({ id: uid(), cards: [...group.cards] })),
      plan: clonePlan(source.plan),
      env: source.env,
      updatedAt: Date.now(),
    }
    decks.value.unshift(copy)
    currentDeckId.value = copy.id
    return copy
  }

  /** 删除整套卡组；删空后自动补一套空白卡组 */
  function removeDeck(id: string) {
    const index = decks.value.findIndex((deck) => deck.id === id)
    if (index < 0) return
    decks.value.splice(index, 1)
    if (!decks.value.length) {
      const deck = blankDeck(DEFAULT_NAME, env.value)
      decks.value.push(deck)
      currentDeckId.value = deck.id
      return
    }
    if (currentDeckId.value === id) {
      currentDeckId.value = decks.value[Math.min(index, decks.value.length - 1)].id
    }
  }

  /* ---- 卡片 ---- */

  /**
   * 区域限制：主卡组只收主卡组卡，额外卡组只收融合 / 同调 / 超量 / 连接怪兽；
   * 副卡组按规则可以放任意卡（包括额外卡组怪兽）。
   */
  function placementError(card: CardData, section: DeckSection): string | null {
    const extra = isExtraDeckCard(card)
    if (section === 'extra' && !extra) {
      return `${card.name} 不是额外卡组怪兽，只有融合 / 同调 / 超量 / 连接怪兽能放入额外卡组`
    }
    if (section === 'main' && extra) {
      return `${card.name} 是额外卡组怪兽，不能放入主卡组`
    }
    return null
  }

  function add(card: CardData, section?: DeckSection): DeckActionResult {
    if (!current.value) return { ok: false, message: '请先新建一套卡组' }

    const target = section || (isExtraDeckCard(card) ? 'extra' : 'main')
    const label = sectionLabel(target)

    const invalid = placementError(card, target)
    if (invalid) return { ok: false, message: invalid }

    const limit = limitOf(card.id)
    if (limit === 0) {
      return { ok: false, message: `${card.name} 在 ${banlistLabel(env.value)} 禁卡表中被禁止使用` }
    }
    if (copiesOf(card.id) >= limit) {
      return {
        ok: false,
        message:
          limit >= MAX_COPIES
            ? `${card.name} 最多只能放 ${MAX_COPIES} 张`
            : `${card.name} 在 ${banlistLabel(env.value)} 禁卡表中最多只能放 ${limit} 张`,
      }
    }
    if (counts.value[target] >= DECK_LIMITS[target]) {
      return { ok: false, message: `${label}已满 ${DECK_LIMITS[target]} 张` }
    }

    const list = lists.value[target]
    const entry = list.find((item) => item.id === card.id)
    if (entry) entry.count += 1
    else list.push({ id: card.id, name: card.name, count: 1 })
    return { ok: true, message: `已加入${label}：${card.name}` }
  }

  /** 移除一张；all 为 true 时移除该卡在本区域的全部张数 */
  function remove(id: number, section: DeckSection, all = false) {
    if (!current.value) return
    const list = lists.value[section]
    const index = list.findIndex((item) => item.id === id)
    if (index < 0) return
    const entry = list[index]
    if (!all && entry.count > 1) {
      entry.count -= 1
      return
    }
    list.splice(index, 1)
  }

  /**
   * 跨区域移动：从 from 挪 count（默认 1）张到 to，整叠移完就把源条目删掉。
   * 卡种（主卡组 / 额外卡组限制）要问卡库，所以由调用方注入 resolve；
   * 查不到卡时就跳过卡种校验，只受区域上限约束。
   */
  function move(
    id: number,
    from: DeckSection,
    to: DeckSection,
    count = 1,
    resolve?: (id: number) => CardData | undefined,
  ): DeckActionResult {
    if (!current.value) return { ok: false, message: '请先新建一套卡组' }
    if (from === to) return { ok: false, message: '还在原来的区域' }

    const source = lists.value[from]
    const index = source.findIndex((item) => item.id === id)
    if (index < 0) return { ok: false, message: '这张卡不在原区域里' }
    const entry = source[index]
    const amount = Math.min(Math.max(1, Math.floor(count) || 1), entry.count)

    const card = resolve?.(id)
    if (card) {
      const invalid = placementError(card, to)
      if (invalid) return { ok: false, message: invalid }
    }
    if (counts.value[to] + amount > DECK_LIMITS[to]) {
      return { ok: false, message: `${sectionLabel(to)}已满 ${DECK_LIMITS[to]} 张` }
    }

    const list = lists.value[to]
    const target = list.find((item) => item.id === id)
    if (target) target.count += amount
    else list.push({ id: entry.id, name: entry.name, count: amount })

    if (entry.count > amount) entry.count -= amount
    else source.splice(index, 1)

    return { ok: true, message: `已移动 ${amount} 张到${sectionLabel(to)}：${entry.name}` }
  }

  function clear(section: DeckSection) {
    if (!current.value) return
    lists.value[section].splice(0, lists.value[section].length)
  }

  function clearAll() {
    clear('main')
    clear('extra')
    clear('side')
  }

  /* ---- 排序 ---- */

  /** 主 / 副卡组：怪兽 → 魔法 → 陷阱 */
  const FRAME_RANK: Record<FrameType, number> = { monster: 0, spell: 1, trap: 2 }
  /** 额外卡组：融合 → 同调 → 超量 → 连接 */
  const EXTRA_RANK = ['融合', '同调', '超量', '连接']
  /** 卡库查不到卡种时排到末尾（同组内仍按卡号） */
  const UNKNOWN_RANK = 9

  function sortRank(section: DeckSection, card: CardData | undefined): number {
    if (!card) return UNKNOWN_RANK
    if (section !== 'extra') return FRAME_RANK[card.frame] ?? UNKNOWN_RANK
    const index = EXTRA_RANK.findIndex((kind) => card.kinds.includes(kind))
    return index < 0 ? UNKNOWN_RANK : index
  }

  /**
   * 一键排序：主卡组 / 副卡组按怪兽 → 魔法 → 陷阱，额外卡组按融合 → 同调 → 超量 → 连接，
   * 同种类内按卡号从小到大。卡种要问卡库，所以由调用方注入 resolve。
   * 一条卡种都查不到（卡库未就绪）时不动现有顺序，避免被排成纯卡号序。
   */
  function sortAll(resolve: (id: number) => CardData | undefined): DeckActionResult {
    const target = current.value
    if (!target) return { ok: false, message: '请先新建一套卡组' }

    const plans: { list: DeckEntry[]; next: DeckEntry[] }[] = []
    let known = 0
    for (const section of DECK_SECTIONS) {
      const list = target[section.id]
      if (list.length < 2) continue
      const ranked = list.map((entry) => {
        const rank = sortRank(section.id, resolve(entry.id))
        if (rank !== UNKNOWN_RANK) known += 1
        return { entry, rank }
      })
      const next = ranked
        .sort((a, b) => a.rank - b.rank || a.entry.id - b.entry.id)
        .map((item) => item.entry)
      plans.push({ list, next })
    }

    if (!known) return { ok: false, message: '卡库还没就绪，暂时无法按种类排序' }

    let changed = false
    for (const { list, next } of plans) {
      if (next.every((entry, index) => entry === list[index])) continue
      list.splice(0, list.length, ...next)
      changed = true
    }

    if (!changed) return { ok: true, message: '已经是按种类和卡号排好的顺序' }
    touch()
    return { ok: true, message: '已排序：怪兽 → 魔法 → 陷阱；额外：融合 → 同调 → 超量 → 连接' }
  }

  /**
   * 卡库就绪 / 补录自定义卡之后，用卡库里的真实数据修一遍卡组与启动率配置：
   * - 异画编号（本体密码 + 1..9）折回本体密码；
   * - 「#卡号」这种占位名换回真名。
   * 折回后同一区域里撞号的条目合并张数，避免出现两条同卡。
   */
  function resolveNames(resolve: (id: number) => { id: number; name: string } | undefined): void {
    let changed = false

    const fixEntry = (target: { id: number; name: string }) => {
      const hit = resolve(target.id)
      if (!hit) return
      if (hit.id !== target.id) {
        target.id = hit.id
        target.name = hit.name
        changed = true
        return
      }
      if (!PLACEHOLDER_NAME.test(target.name) || hit.name === target.name) return
      target.name = hit.name
      changed = true
    }

    const fixSlot = (slot: { cards: { id: number; name: string }[] }) => {
      for (const card of slot.cards) {
        const hit = resolve(card.id)
        if (!hit) continue
        if (hit.id !== card.id) {
          card.id = hit.id
          card.name = hit.name
          changed = true
          continue
        }
        if (!PLACEHOLDER_NAME.test(card.name) || hit.name === card.name) continue
        card.name = hit.name
        changed = true
      }
    }

    const fixClauses = (clauses: RateClause[]) => {
      for (const clause of clauses) for (const slot of clause.slots) fixSlot(slot)
    }

    /** 异画折回本体后可能和本体条目撞号，合并成一条 */
    const mergeById = (list: DeckEntry[]) => {
      const seen = new Map<number, DeckEntry>()
      for (let index = 0; index < list.length; index += 1) {
        const entry = list[index]
        const hit = seen.get(entry.id)
        if (!hit) {
          seen.set(entry.id, entry)
          continue
        }
        hit.count += entry.count
        list.splice(index, 1)
        index -= 1
        changed = true
      }
    }

    for (const deck of decks.value) {
      for (const section of DECK_SECTIONS) {
        const list = deck[section.id]
        for (const entry of list) fixEntry(entry)
        mergeById(list)
      }
      const plan = deck.plan
      if (!plan) continue
      fixClauses(plan.starters)
      for (const blocker of plan.blockers) {
        for (const card of blocker.cards) fixEntry(card)
        fixClauses(blocker.exempt ?? [])
      }
      for (const effect of plan.effects) fixClauses(effect.requirement)
    }

    if (changed) touch()
  }

  /**
   * 用导入的内容整体覆盖当前卡组（ydk 导入）。
   * 数量校验任何一项不过就整体拒绝，避免只改了一半。
   */
  function replaceAll(sections: Record<DeckSection, DeckEntry[]>): DeckActionResult {
    const target = current.value
    if (!target) return { ok: false, message: '请先新建一套卡组' }

    const clean = (list: DeckEntry[] | undefined): DeckEntry[] =>
      (list || [])
        .filter((entry) => entry && entry.id > 0 && entry.count > 0)
        .map((entry) => ({ id: entry.id, name: entry.name, count: Math.floor(entry.count) }))

    const next: Record<DeckSection, DeckEntry[]> = {
      main: clean(sections.main),
      extra: clean(sections.extra),
      side: clean(sections.side),
    }

    for (const section of DECK_SECTIONS) {
      const used = next[section.id].reduce((sum, entry) => sum + entry.count, 0)
      if (used > section.limit) {
        return { ok: false, message: `${section.label} ${used} 张，超过 ${section.limit} 张上限` }
      }
    }

    const copies = new Map<number, { count: number; name: string }>()
    for (const section of DECK_SECTIONS) {
      for (const entry of next[section.id]) {
        const hit = copies.get(entry.id)
        if (hit) hit.count += entry.count
        else copies.set(entry.id, { count: entry.count, name: entry.name })
      }
    }
    for (const info of copies.values()) {
      if (info.count > MAX_COPIES) {
        return { ok: false, message: `「${info.name}」合计 ${info.count} 张，超过同名 ${MAX_COPIES} 张` }
      }
    }

    target.main = next.main
    target.extra = next.extra
    target.side = next.side
    touch()

    const size = (list: DeckEntry[]) => list.reduce((sum, entry) => sum + entry.count, 0)
    return {
      ok: true,
      message: `已导入：主 ${size(next.main)} · 额 ${size(next.extra)} · 副 ${size(next.side)}`,
    }
  }

  /* ---- 启动率配置 ---- */

  function addStarter(): StarterGroup | null {
    const target = current.value
    if (!target) return null
    const group: StarterGroup = { id: uid(), cards: [] }
    target.starters.push(group)
    touch()
    return group
  }

  function removeStarter(id: string) {
    const target = current.value
    if (!target) return
    target.starters = target.starters.filter((group) => group.id !== id)
    touch()
  }

  function findStarter(starterId: string): StarterGroup | undefined {
    return current.value?.starters.find((group) => group.id === starterId)
  }

  function addStarterCard(starterId: string, cardId: number): DeckActionResult {
    const group = findStarter(starterId)
    if (!group) return { ok: false, message: '启动组合不存在' }
    if (group.cards.includes(cardId)) return { ok: false, message: '这张卡已经在该启动组合里' }
    if (group.cards.length >= MAX_STARTER_CARDS) {
      return { ok: false, message: `每组启动卡最多 ${MAX_STARTER_CARDS} 张` }
    }
    group.cards.push(cardId)
    touch()
    return { ok: true, message: '已加入启动组合' }
  }

  function removeStarterCard(starterId: string, cardId: number) {
    const group = findStarter(starterId)
    if (!group) return
    group.cards = group.cards.filter((id) => id !== cardId)
    touch()
  }

  /* ---- 启动率配置 ---- */

  function patchPlan(mutate: (plan: RatePlan) => void) {
    const target = current.value
    if (!target) return
    if (!target.plan) target.plan = blankPlan()
    mutate(target.plan)
    touch()
  }

  watch(
    () => ({ decks: decks.value, currentId: currentDeckId.value }),
    (value) => persist(value),
    { deep: true },
  )

  return {
    decks,
    currentDeckId,
    current,
    name,
    env,
    lists,
    counts,
    total,
    copyIndex,
    copiesOf,
    totalOf,
    limitOf,
    limitTagOf,
    violations,
    violationOf,
    enforceBanlist,
    select,
    create,
    duplicate,
    removeDeck,
    add,
    remove,
    move,
    clear,
    clearAll,
    sortAll,
    resolveNames,
    replaceAll,
    addStarter,
    removeStarter,
    addStarterCard,
    removeStarterCard,
    patchPlan,
  }
})
