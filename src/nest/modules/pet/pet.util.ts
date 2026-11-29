/**
 * pet 域公共工具：ID / 上海时区日键 / 分页 / 随机 / 视图映射
 */
import { randomUUID } from 'crypto'
import type { Pet, PetInventory, PetWallet } from '@prisma/client'
import { growthNeed, staminaCapOf } from './pet.constants'

export function genId(): string {
  return randomUUID().replace(/-/g, '')
}

/** 上海时区（UTC+8）当日 YYYYMMDD */
export function dayKey(offsetDays = 0, base: Date = new Date()): string {
  const t = base.getTime() + 8 * 3600 * 1000 + offsetDays * 86400000
  const d = new Date(t)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}${m}${day}`
}

/** 上海时区当日零点（供 @db.Date 字段使用） */
export function todayDateOnly(base: Date = new Date()): Date {
  const t = new Date(base.getTime() + 8 * 3600 * 1000)
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()))
}

/** 上海时区当日 00:00 的真实时刻（供 createdAt 范围查询） */
export function shanghaiDayStart(base: Date = new Date()): Date {
  return new Date(todayDateOnly(base).getTime() - 8 * 3600 * 1000)
}

export function fmtDate(value?: Date | null): string {
  if (!value) return ''
  const t = new Date(value.getTime() + 8 * 3600 * 1000)
  const y = t.getUTCFullYear()
  const m = String(t.getUTCMonth() + 1).padStart(2, '0')
  const d = String(t.getUTCDate()).padStart(2, '0')
  const hh = String(t.getUTCHours()).padStart(2, '0')
  const mm = String(t.getUTCMinutes()).padStart(2, '0')
  return `${y}-${m}-${d} ${hh}:${mm}`
}

export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(v))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function pageArgs(query: Record<string, unknown>) {
  const page = clampInt(query.page, 1, 100000, 1)
  const pageSize = clampInt(query.pageSize, 1, 50, 20)
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize }
}

export function pickWeighted<T extends { prob: number }>(list: readonly T[]): T {
  const total = list.reduce((s, i) => s + i.prob, 0)
  let r = Math.random() * total
  for (const item of list) {
    r -= item.prob
    if (r <= 0) return item
  }
  return list[list.length - 1]
}

export function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

export function maskName(name?: string | null): string {
  const s = String(name || '')
  if (!s) return '星旅人'
  if (s.length <= 1) return s + '*'
  return s[0] + '*'.repeat(Math.min(3, s.length - 1))
}

export function parseUserId(auth: {
  uid?: unknown
  userId?: unknown
  sub?: unknown
} | null): bigint | null {
  if (!auth) return null
  const raw = auth.uid ?? auth.userId ?? auth.sub
  if (raw === undefined || raw === null || raw === '') return null
  const s = String(raw)
  if (!/^\d+$/.test(s)) return null
  const n = BigInt(s)
  return n > 0n ? n : null
}

export function petView(pet: Pet) {
  const cap = staminaCapOf(pet.level)
  const need = pet.level >= 50 ? 0 : growthNeed(pet.level)
  return {
    id: pet.id,
    userId: String(pet.userId),
    species: pet.species,
    name: pet.name,
    skinKey: pet.skinKey,
    level: pet.level,
    growth: pet.growth,
    winPoints: pet.winPoints,
    stamina: pet.stamina,
    staminaCap: cap,
    intimacy: pet.intimacy,
    status: pet.status,
    adoptAt: pet.adoptAt,
    lastFeedAt: pet.lastFeedAt,
    privacyVisit: pet.privacyVisit,
    growthNeed: need,
    growthPercent: need > 0 ? Math.min(100, Math.round((pet.growth / need) * 100)) : 100,
    maxLevel: pet.level >= 50,
  }
}

export function walletView(wallet: PetWallet) {
  return {
    coins: wallet.coins,
    lastCollectAt: wallet.lastCollectAt,
    shieldUntil: wallet.shieldUntil,
    lotteryPity: wallet.lotteryPity,
    fishBuffDay: wallet.fishBuffDay,
    updatedAt: wallet.updatedAt,
  }
}

export function inventoryView(list: PetInventory[]) {
  return list.map(i => ({ itemKey: i.itemKey, qty: i.qty }))
}

export function jsonValue<T = unknown>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback
  return v as T
}
