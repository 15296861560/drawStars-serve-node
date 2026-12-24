/**
 * dealer 域公共工具：ID / 上海时区日键 / 分页 / 格式化 / 安全解析
 */
import { randomInt, randomUUID } from 'crypto'

export function genId(): string {
  return randomUUID().replace(/-/g, '')
}

/** 上海时区（UTC+8）当日 YYYYMMDD */
export function dayKey(base: Date = new Date(), offsetDays = 0): string {
  const t = base.getTime() + 8 * 3600 * 1000 + offsetDays * 86400000
  const d = new Date(t)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}${m}${day}`
}

export function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

/** 统一时间展示格式 yyyy-MM-dd HH:mm:ss（东八区） */
export function fmtDateTime(value?: Date | number | string | null): string {
  if (!value) return ''
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const t = new Date(d.getTime() + 8 * 3600 * 1000)
  return (
    `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())} ` +
    `${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}:${pad2(t.getUTCSeconds())}`
  )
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

/** 6 位数字房号（100000–999999），密码学随机源 */
export function randomRoomNo(): string {
  return String(randomInt(100000, 1000000))
}

/** 昵称清洗：trim + 截断 32 字；空则回落默认名 */
export function cleanName(raw: unknown, fallback = '星河旅人'): string {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 32)
  return s || fallback
}

/** 版型名清洗 */
export function cleanBoardName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 40)
}

export function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

/** 洗牌（密码学随机源 Fisher–Yates） */
export function shuffle<T>(list: T[]): T[] {
  const arr = list.slice()
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1)
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

/** 字符串安全截断 */
export function clip(raw: unknown, max: number): string {
  return String(raw ?? '').slice(0, max)
}

/** 简单文本校验：不含不可见控制字符 */
export function hasControlChars(s: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(s)
}
