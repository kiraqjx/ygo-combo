/**
 * 禁卡表（TCG / OCG）。
 *
 * 只做这两个环境：Master Duel 没有可直接消费的公开接口（YGOPRODeck 的
 * `?banlist=md` 会明确报错），硬塞一份第三方快照又要额外维护卡号映射，
 * 所以界面上只给 OCG / TCG 两档。
 *
 * 数据形状统一成「环境 → 卡号 → 允许张数」：
 *   - 只收录受限的卡（0 / 1 / 2），没出现 = 无限制；
 *   - 默认用 `public/banlists.json` 快照（`npm run assets:banlist` 生成，约 10KB）；
 *   - 快照过期 / 缓存缺失时再从 YGOPRODeck 拉（接口带 `Access-Control-Allow-Origin: *`，
 *     纯前端可直接请求），成功就写回 localStorage 顶掉快照。
 */
export type BanlistFormat = 'ocg' | 'tcg'

export interface BanlistFormatMeta {
  id: BanlistFormat
  label: string
}

export const BANLIST_FORMATS: BanlistFormatMeta[] = [
  { id: 'ocg', label: 'OCG' },
  { id: 'tcg', label: 'TCG' },
]

/** 老卡组 / 新建卡组默认按 OCG */
export const DEFAULT_BANLIST_FORMAT: BanlistFormat = 'ocg'

/** 0 = 禁止，1 / 2 = 限 1 / 限 2，3 = 无限制 */
export type CardLimit = 0 | 1 | 2 | 3

export const UNLIMITED_LIMIT: CardLimit = 3

export function isBanlistFormat(value: unknown): value is BanlistFormat {
  return value === 'ocg' || value === 'tcg'
}

export function banlistLabel(format: BanlistFormat): string {
  return BANLIST_FORMATS.find((item) => item.id === format)?.label || format.toUpperCase()
}

export interface BanlistData {
  /** 快照生成 / 远端拉取的日期（YYYY-MM-DD）。接口不提供「生效日期」，只能记抓取时间 */
  updatedAt: string
  /** 环境 → 卡号 → 允许张数；只包含受限的卡 */
  lists: Record<BanlistFormat, Record<number, CardLimit>>
}

export interface LimitTag {
  text: string
  tone: 'forbidden' | 'limited' | 'semi'
}

/** 禁止 / 限 1 / 限 2 的展示文案；无限制返回 null */
export function limitTag(limit: CardLimit): LimitTag | null {
  if (limit === 0) return { text: '禁止', tone: 'forbidden' }
  if (limit === 1) return { text: '限1', tone: 'limited' }
  if (limit === 2) return { text: '限2', tone: 'semi' }
  return null
}

/* ------------------------------------------------------------------ */
/* 解析                                                                */
/* ------------------------------------------------------------------ */

const SNAPSHOT_URL = `${import.meta.env.BASE_URL}banlists.json`
const REMOTE_URL = (format: BanlistFormat) =>
  `https://db.ygoprodeck.com/api/v7/cardinfo.php?banlist=${format}`

/** YGOPRODeck 的 status 文案 → 允许张数 */
const REMOTE_STATUS_LIMIT: Record<string, CardLimit> = {
  Forbidden: 0,
  Limited: 1,
  'Semi-Limited': 2,
}

function toCardLimit(value: unknown): CardLimit | null {
  const number = Number(value)
  if (number === 0 || number === 1 || number === 2) return number
  if (number === 3) return UNLIMITED_LIMIT
  return null
}

/** 快照里的一环境：`{ "89631139": 0 }` → `{ 89631139: 0 }`，无限制的条目不收 */
function normalizeList(value: unknown): Record<number, CardLimit> {
  const out: Record<number, CardLimit> = {}
  if (!value || typeof value !== 'object') return out
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const id = Number(key)
    const limit = toCardLimit(item)
    if (id > 0 && limit !== null && limit !== UNLIMITED_LIMIT) out[id] = limit
  }
  return out
}

/** 校验并归一化快照文件；两个环境都空视为无效（不能当成「全部无限制」） */
export function normalizeBanlistSnapshot(raw: unknown): BanlistData | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as { updatedAt?: unknown; lists?: Record<string, unknown> }
  const lists: Record<BanlistFormat, Record<number, CardLimit>> = {
    ocg: normalizeList(record.lists?.ocg),
    tcg: normalizeList(record.lists?.tcg),
  }
  if (!Object.keys(lists.ocg).length && !Object.keys(lists.tcg).length) return null
  const updatedAt = typeof record.updatedAt === 'string' ? record.updatedAt : todayString()
  return { updatedAt, lists }
}

/** YGOPRODeck 的 `cardinfo.php?banlist=` 响应 → 一个环境的限制表 */
export function parseRemoteBanlist(json: unknown, format: BanlistFormat): Record<number, CardLimit> {
  const cards = (json as { data?: unknown })?.data
  if (!Array.isArray(cards)) throw new Error('禁卡表接口返回结构异常')
  const field = `ban_${format}`
  const out: Record<number, CardLimit> = {}
  for (const item of cards as Record<string, unknown>[]) {
    const id = Number(item?.id)
    if (!(id > 0)) continue
    const status = (item?.banlist_info as Record<string, unknown> | undefined)?.[field]
    const limit = typeof status === 'string' ? REMOTE_STATUS_LIMIT[status] : undefined
    if (limit !== undefined && limit !== UNLIMITED_LIMIT) out[id] = limit
  }
  return out
}

function todayString(): string {
  const date = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/* ------------------------------------------------------------------ */
/* 拉取                                                                */
/* ------------------------------------------------------------------ */

/** 读构建期快照；拿不到 / 结构不对都返回 null，由调用方决定退化方式 */
export async function fetchBanlistSnapshot(): Promise<BanlistData | null> {
  try {
    const res = await fetch(SNAPSHOT_URL, { cache: 'no-cache' })
    if (!res.ok) return null
    return normalizeBanlistSnapshot(await res.json())
  } catch {
    return null
  }
}

/**
 * 从 YGOPRODeck 拉全部环境。任一环境失败就整体抛错（不返回半张表，
 * 否则另一个环境会变成「全部无限制」，比没有数据更误导）。
 */
export async function fetchRemoteBanlists(formats: BanlistFormat[]): Promise<BanlistData> {
  const lists: Record<BanlistFormat, Record<number, CardLimit>> = { ocg: {}, tcg: {} }
  await Promise.all(
    formats.map(async (format) => {
      const res = await fetch(REMOTE_URL(format))
      if (!res.ok) throw new Error(`禁卡表拉取失败（${format.toUpperCase()} HTTP ${res.status}）`)
      const parsed = parseRemoteBanlist(await res.json(), format)
      if (!Object.keys(parsed).length) throw new Error(`禁卡表接口没有返回 ${format.toUpperCase()} 数据`)
      lists[format] = parsed
    }),
  )
  return { updatedAt: todayString(), lists }
}

/* ------------------------------------------------------------------ */
/* 本地缓存                                                            */
/* ------------------------------------------------------------------ */

const CACHE_KEY = 'ygo-banlists-v1'
/** 超过一周就后台刷新一次；拉失败继续用旧数据 */
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000

export interface BanlistCache {
  fetchedAt: number
  data: BanlistData
}

export function readBanlistCache(): BanlistCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { fetchedAt?: unknown; data?: unknown }
    const data = normalizeBanlistSnapshot(parsed.data)
    const fetchedAt = Number(parsed.fetchedAt)
    if (!data || !Number.isFinite(fetchedAt)) return null
    return { fetchedAt, data }
  } catch {
    return null
  }
}

export function writeBanlistCache(data: BanlistData): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), data }))
  } catch {
    /* 隐私模式 / 配额满时忽略，下次仍走快照 */
  }
}

export function isBanlistCacheFresh(fetchedAt: number): boolean {
  return Date.now() - fetchedAt < CACHE_TTL
}

/** 环境 → 卡号的允许张数；表里没有就是无限制 */
export function limitOf(
  lists: Record<BanlistFormat, Record<number, CardLimit>>,
  id: number,
  format: BanlistFormat,
): CardLimit {
  return lists[format]?.[id] ?? UNLIMITED_LIMIT
}
