import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import {
  BANLIST_FORMATS,
  UNLIMITED_LIMIT,
  fetchBanlistSnapshot,
  fetchRemoteBanlists,
  isBanlistCacheFresh,
  limitOf as limitOfLists,
  readBanlistCache,
  writeBanlistCache,
  type BanlistData,
  type BanlistFormat,
  type CardLimit,
} from '@/lib/banlist'

/**
 * 禁卡表：只负责「拿到数据」和「按卡号查允许张数」。
 *
 * 环境（ocg / tcg）记在每套卡组上（`SavedDeck.env`），这里不持有当前环境，
 * 免得卡组页与卡库页对「当前环境」理解不一致。
 *
 * 加载顺序：localStorage 缓存 → `public/banlists.json` 快照 → 远端。
 * 数据没拿到时 `limitOf` 一律返回无限制：宁可少拦，也不能在卡库 / 网络慢的时候
 * 把正常卡组锁死。
 */
export const useBanlistStore = defineStore('banlist', () => {
  const data = shallowRef<BanlistData | null>(null)
  const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const error = ref('')

  let started: Promise<void> | null = null
  let syncing = false

  const ready = computed(() => status.value === 'ready' && !!data.value)
  const updatedAt = computed(() => data.value?.updatedAt || '')
  const lists = computed<Record<BanlistFormat, Record<number, CardLimit>>>(
    () => data.value?.lists ?? { ocg: {}, tcg: {} },
  )

  function apply(next: BanlistData) {
    data.value = next
    status.value = 'ready'
    error.value = ''
  }

  function limitOf(id: number, format: BanlistFormat): CardLimit {
    if (!ready.value) return UNLIMITED_LIMIT
    return limitOfLists(lists.value, id, format)
  }

  /** 该环境下受限的卡片数量（界面提示「数据是否真的载入」用） */
  function countOf(format: BanlistFormat): number {
    return Object.keys(lists.value[format] ?? {}).length
  }

  async function syncRemote(): Promise<void> {
    if (syncing) return
    syncing = true
    try {
      const next = await fetchRemoteBanlists(
        BANLIST_FORMATS.map((item) => item.id),
      )
      apply(next)
      writeBanlistCache(next)
    } finally {
      syncing = false
    }
  }

  function load(): Promise<void> {
    if (started) return started
    started = (async () => {
      status.value = 'loading'

      const cached = readBanlistCache()
      if (cached) {
        apply(cached.data)
        // 过期就后台静默更新；失败继续用旧表（卡片状态比「没数据」更有用）
        if (!isBanlistCacheFresh(cached.fetchedAt)) void syncRemote().catch(() => {})
        return
      }

      const snapshot = await fetchBanlistSnapshot()
      if (snapshot) {
        apply(snapshot)
        return
      }

      try {
        await syncRemote()
      } catch (e) {
        status.value = 'error'
        error.value = e instanceof Error ? e.message : '禁卡表加载失败'
      }
    })()
    return started
  }

  /** 界面上「刷新禁卡表」：失败会把错误抛给调用方 toast */
  async function refresh(): Promise<void> {
    try {
      await syncRemote()
    } catch (e) {
      error.value = e instanceof Error ? e.message : '禁卡表更新失败'
      if (!data.value) status.value = 'error'
      throw e
    }
  }

  function retry(): Promise<void> {
    started = null
    return load()
  }

  return {
    data,
    status,
    error,
    ready,
    updatedAt,
    lists,
    limitOf,
    countOf,
    load,
    refresh,
    retry,
  }
})
