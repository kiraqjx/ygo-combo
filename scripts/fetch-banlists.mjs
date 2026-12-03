#!/usr/bin/env node
/**
 * 生成禁卡表快照 public/banlists.json（TCG / OCG）。
 *
 * 数据来自 YGOPRODeck 的 `cardinfo.php?banlist=<环境>`：接口按**卡号**返回受限制的
 * 卡与 `banlist_info.ban_tcg / ban_ocg`（Forbidden / Limited / Semi-Limited），
 * 正好对得上本站卡库的 passcode，不需要额外映射。
 *
 * 它不支持 Master Duel（`banlist=md` 会直接报错），所以站内只提供 TCG / OCG 两个环境。
 *
 * 产物落 public/：vite dev 直接供出、build 自动复制进 dist，不依赖 VITE_DUEL_ASSET_BASE。
 * 前端优先用这份快照（约 20KB），之后按需从远端刷新（npm run assets:banlist 只是让
 * 仓库里的默认数据跟上最新卡表）。
 *
 * 用法：npm run assets:banlist
 */
import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'public', 'banlists.json')

/** 站内只支持这两个环境（MD 没有可用接口） */
const FORMATS = ['ocg', 'tcg']
const REMOTE = (format) => `https://db.ygoprodeck.com/api/v7/cardinfo.php?banlist=${format}`
/** YGOPRODeck 的状态文案 → 允许张数 */
const STATUS_LIMIT = { Forbidden: 0, Limited: 1, 'Semi-Limited': 2 }

async function fetchOne(format) {
  const res = await fetch(REMOTE(format))
  if (!res.ok) throw new Error(`${format} 禁卡表拉取失败（HTTP ${res.status}）`)
  const json = await res.json()
  const cards = Array.isArray(json?.data) ? json.data : []
  if (!cards.length) throw new Error(`${format} 禁卡表为空，接口结构可能变了`)

  const limits = new Map()
  for (const card of cards) {
    const id = Number(card?.id)
    if (!(id > 0)) continue
    const limit = STATUS_LIMIT[card?.banlist_info?.[`ban_${format}`]]
    if (limit === undefined) continue
    limits.set(id, limit)
  }
  if (!limits.size) throw new Error(`${format} 禁卡表里没有解析出任何限制条目`)

  // 按卡号排序，产物 diff 才稳定
  const sorted = {}
  for (const id of [...limits.keys()].sort((a, b) => a - b)) sorted[id] = limits.get(id)
  return sorted
}

const lists = {}
for (const format of FORMATS) {
  lists[format] = await fetchOne(format)
  console.log(`${format}: ${Object.keys(lists[format]).length} 张受限制`)
}

const payload = {
  updatedAt: new Date().toISOString().slice(0, 10),
  source: REMOTE('<format>'),
  /** 环境 → { 卡号: 0 禁止 / 1 限 1 / 2 限 2 }；没出现的卡视为无限制 */
  lists,
}

writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`已写入 ${OUT}`)
