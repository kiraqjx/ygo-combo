/**
 * 禁卡表预测的共享定义：四个档位、卡片与预测条目的数据形状。
 *
 * 页面（BanPredictView）、持久化（stores/banPredict）和导出图片（banPredictPoster）
 * 都用这里的档位元数据，保证「禁止 / 限制 / 准限制 / 无限制」的文案与配色一致。
 */
import type { BanlistFormat } from './banlist'

export type PredictionTier = 'ban' | 'limited' | 'semi' | 'free'

export interface PredictionCard {
  id: number
  name: string
}

export type PredictionTiers = Record<PredictionTier, PredictionCard[]>

export interface BanPrediction {
  id: string
  title: string
  env: BanlistFormat
  tiers: PredictionTiers
  createdAt: number
  updatedAt: number
}

export interface PredictionTierMeta {
  id: PredictionTier
  /** 完整档位名，用在行标题和导出图片里 */
  label: string
  /** 侧栏里的小按钮文字 */
  short: string
  /** 该档位允许投入的张数（3 = 无限制） */
  limit: 0 | 1 | 2 | 3
  /** 行标题里的说明 */
  hint: string
  /** 档位主色（界面与导出图片共用） */
  accent: string
}

export const PREDICTION_TIERS: PredictionTierMeta[] = [
  { id: 'ban', label: '禁止', short: '禁', limit: 0, hint: '禁止（0 张）', accent: '#e0605a' },
  { id: 'limited', label: '限制', short: '限', limit: 1, hint: '限制（1 张）', accent: '#e09a4f' },
  { id: 'semi', label: '准限制', short: '准', limit: 2, hint: '准限制（2 张）', accent: '#d9b94f' },
  { id: 'free', label: '无限制', short: '无', limit: 3, hint: '无限制（3 张）', accent: '#6fae7d' },
]

export const PREDICTION_TIER_IDS: PredictionTier[] = PREDICTION_TIERS.map((item) => item.id)

export function tierMeta(tier: PredictionTier): PredictionTierMeta {
  return PREDICTION_TIERS.find((item) => item.id === tier) ?? PREDICTION_TIERS[0]
}

export function emptyTiers(): PredictionTiers {
  return { ban: [], limited: [], semi: [], free: [] }
}

export function tierCount(tiers: PredictionTiers): number {
  return PREDICTION_TIER_IDS.reduce((sum, key) => sum + (tiers[key]?.length ?? 0), 0)
}
