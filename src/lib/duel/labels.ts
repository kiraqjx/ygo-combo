import { OcgLocation, OcgPosition, type OcgAttribute, type OcgRace } from 'ocgcore-wasm'

export const PHASE_LABELS: Record<number, string> = {
  1: '抽卡阶段',
  2: '准备阶段',
  4: '主要阶段 1',
  8: '战斗阶段',
  16: '主要阶段 2',
  32: '结束阶段',
}

/** 区域 + 格位 → 中文短标签（手卡 / 怪兽区 2 / 墓地……） */
export function zoneLabel(location: number, sequence = 0): string {
  if (location & OcgLocation.OVERLAY) return '超量素材'
  if (location & OcgLocation.MZONE) return sequence >= 5 ? `额外怪兽区 ${sequence - 4}` : `怪兽区 ${sequence + 1}`
  // SZONE 的 5 号位是场地区（内核就是这么存的）
  if (location & OcgLocation.SZONE) return sequence >= 5 ? '场地区' : `魔陷区 ${sequence + 1}`
  if (location & OcgLocation.FZONE) return '场地区'
  if (location & OcgLocation.PZONE) return `灵摆区 ${sequence + 1}`
  if (location & OcgLocation.HAND) return '手卡'
  if (location & OcgLocation.DECK) return '卡组'
  if (location & OcgLocation.EXTRA) return '额外卡组'
  if (location & OcgLocation.GRAVE) return '墓地'
  if (location & OcgLocation.REMOVED) return '除外'
  return '未知区域'
}

/** 表示形式掩码 → 中文 */
export function positionLabel(position: number): string {
  if (position & OcgPosition.FACEUP_ATTACK) return '表侧攻击'
  if (position & OcgPosition.FACEUP_DEFENSE) return '表侧守备'
  if (position & OcgPosition.FACEDOWN_DEFENSE) return '里侧守备'
  if (position & OcgPosition.FACEDOWN_ATTACK) return '里侧攻击'
  return '未知'
}

export function isAttackPosition(position: number): boolean {
  return Boolean(position & OcgPosition.ATTACK)
}

/**
 * 里侧（盖放）。场上按规则不能看见卡面，界面要显示卡背，
 * 否则自己盖放的魔陷/怪兽会直接亮出卡图。
 */
export function isFaceDown(position: number): boolean {
  return Boolean(position & OcgPosition.FACEDOWN)
}

/* ---------------------------------------------------------------- */
/* 宣言类（属性 / 种族）：内核给的是位掩码，界面要拆成一个个可选项 */
/* ---------------------------------------------------------------- */

/** 属性位掩码 → 中文，对照 ocgcore 的 `OcgAttribute` */
const ATTRIBUTE_LABELS: readonly [number, string][] = [
  [1, '地'],
  [2, '水'],
  [4, '炎'],
  [8, '风'],
  [16, '光'],
  [32, '暗'],
  [64, '神'],
]

/** 种族位掩码 → 中文，对照 ocgcore 的 `OcgRace` */
const RACE_LABELS: readonly [bigint, string][] = [
  [1n, '战士'],
  [2n, '魔法师'],
  [4n, '天使'],
  [8n, '恶魔'],
  [16n, '不死'],
  [32n, '机械'],
  [64n, '水'],
  [128n, '炎'],
  [256n, '岩石'],
  [512n, '鸟兽'],
  [1024n, '植物'],
  [2048n, '昆虫'],
  [4096n, '雷'],
  [8192n, '龙'],
  [16384n, '兽'],
  [32768n, '兽战士'],
  [65536n, '恐龙'],
  [131072n, '鱼'],
  [262144n, '海龙'],
  [524288n, '爬虫'],
  [1048576n, '念动力'],
  [2097152n, '幻神兽'],
  [4194304n, '创造神'],
  [8388608n, '幻龙'],
  [16777216n, '电子界'],
  [33554432n, '幻想魔'],
]

/** 属性掩码 → 中文（多属性用「／」连接） */
export function attributeLabel(mask: number): string {
  const names = ATTRIBUTE_LABELS.filter(([bit]) => (mask & bit) !== 0).map(([, name]) => name)
  return names.length ? names.join('／') : `属性 ${mask}`
}

/** 种族掩码 → 中文（多种族用「／」连接） */
export function raceLabel(mask: bigint): string {
  const names = RACE_LABELS.filter(([bit]) => (mask & bit) !== 0n).map(([, name]) => name)
  return names.length ? names.join('／') : `种族 ${mask}`
}

/**
 * 属性掩码拆成单独的属性值，给宣言界面逐项列出来。
 * 新版本内核追加的属性这里没有中文名时仍然要能选中，
 * 所以未知位按原值保留。
 */
export function parseAttributes(mask: number): OcgAttribute[] {
  const known = ATTRIBUTE_LABELS.filter(([bit]) => (mask & bit) !== 0).map(([bit]) => bit)
  if (known.length) return known as OcgAttribute[]
  return mask ? [mask as OcgAttribute] : []
}

/** 种族掩码拆成单独的种族值（同上：未知位按原值保留） */
export function parseRaces(mask: bigint): OcgRace[] {
  const known = RACE_LABELS.filter(([bit]) => (mask & bit) !== 0n).map(([bit]) => bit)
  if (known.length) return known as OcgRace[]
  return mask ? [mask as OcgRace] : []
}
