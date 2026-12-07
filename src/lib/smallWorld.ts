import type { CardData } from '@/types'

/** 小世界现象比较的五项：种族、属性、等级、攻击力、守备力 */
export type PropertyKind = 'race' | 'attribute' | 'level' | 'atk' | 'def'

export const PROPERTY_LABELS: Record<PropertyKind, string> = {
  race: '种族',
  attribute: '属性',
  level: '等级',
  atk: '攻击力',
  def: '守备力',
}

export interface PropertyMatch {
  kind: PropertyKind
  value: string
}

/** 小世界现象只会涉及怪兽 */
export function isSmallWorldMonster(card: CardData | null | undefined): card is CardData {
  return Boolean(card && card.frame === 'monster')
}

/** 两只怪兽在种族 / 属性 / 等级 / 攻击力 / 守备力中重合的全部项 */
export function matchProperties(a: CardData, b: CardData): PropertyMatch[] {
  const out: PropertyMatch[] = []
  if (a.race && b.race && a.race === b.race) {
    out.push({ kind: 'race', value: b.race })
  }
  if (a.attribute && b.attribute && a.attribute === b.attribute) {
    out.push({ kind: 'attribute', value: b.attribute })
  }
  if (a.level != null && b.level != null && a.level === b.level) {
    out.push({ kind: 'level', value: `${b.level}` })
  }
  if (a.atk != null && b.atk != null && a.atk === b.atk) {
    out.push({ kind: 'atk', value: `${b.atk}` })
  }
  if (a.def != null && b.def != null && a.def === b.def) {
    out.push({ kind: 'def', value: `${b.def}` })
  }
  return out
}

/**
 * 小世界现象的判定：五项中「只有 1 项」相同才算成立。
 * 返回那唯一相同的项，不成立返回 null。
 */
export function exactOneMatch(a: CardData, b: CardData): PropertyMatch | null {
  const matches = matchProperties(a, b)
  return matches.length === 1 ? matches[0] : null
}

/** 单个重合项，如「属性「光」」 */
export function formatMatch(match: PropertyMatch): string {
  return `${PROPERTY_LABELS[match.kind]}「${match.value}」`
}

/** 一段 A -> B -> C 里的中转怪兽 B */
export interface SmallWorldBridge {
  /** 从卡组选出、确认后里侧除外的怪兽 */
  card: CardData
  /** A 与 B 唯一相同的一项 */
  from: PropertyMatch
  /** B 与 C 唯一相同的一项 */
  to: PropertyMatch
}

/** 一张能加入手卡的目标卡 C，以及走到它的全部中转 */
export interface SmallWorldTarget {
  card: CardData
  bridges: SmallWorldBridge[]
  /** C 与手卡的 A 同名：卡组里还要剩 1 张（合计至少 2 张） */
  sameAsHand: boolean
}

/**
 * 从手卡的 A 出发，枚举它能检索到的全部 C。
 *
 * `pool` 是主卡组里参与比较的怪兽，`copies` 是卡号 → 张数（A 与 C 同名时要用）。
 * 同名怪兽五项全同，所以 A -> A、B -> B 天然不成立，不用额外排除。
 */
export function smallWorldTargets(
  hand: CardData,
  pool: readonly CardData[],
  copies: ReadonlyMap<number, number>,
): SmallWorldTarget[] {
  const targets = new Map<number, SmallWorldTarget>()
  for (const bridge of pool) {
    const from = exactOneMatch(hand, bridge)
    if (!from) continue
    for (const card of pool) {
      // B 与 C 不会是同一张：同名怪兽五项全同，凑不出「只有 1 项」
      if (card.id === bridge.id) continue
      const to = exactOneMatch(bridge, card)
      if (!to) continue
      const sameAsHand = card.id === hand.id
      if (sameAsHand && (copies.get(card.id) ?? 0) < 2) continue
      const existing = targets.get(card.id)
      if (existing) existing.bridges.push({ card: bridge, from, to })
      else targets.set(card.id, { card, bridges: [{ card: bridge, from, to }], sameAsHand })
    }
  }
  const list = [...targets.values()]
  for (const target of list) {
    target.bridges.sort((a, b) => a.card.name.localeCompare(b.card.name, 'zh-Hans-CN'))
  }
  return list.sort((a, b) => a.card.name.localeCompare(b.card.name, 'zh-Hans-CN'))
}
