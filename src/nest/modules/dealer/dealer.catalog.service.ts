/**
 * 发牌助手目录域：全局配置 / 内置版型 / 内置身份库 / 规则文档
 * - 用户侧只读（catalog / rules / ruleDetail）
 * - PC 管理端（x-admin-key）可增删改内置版型、身份库、规则文档与全局参数
 * - 启动时幂等写入种子数据（仅对应表为空时），保证内置版型 30 套 / 身份 79 个 / 规则 14 篇可用
 */
import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { DealerBoard, DealerRole, DealerRuleDoc } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { DealerException } from './dealer.exception'
import {
  CATEGORY_NAMES,
  CAMP_NAMES,
  DEALER_CODES,
  DEALER_DEFAULTS,
  RULE_CATEGORY_NAMES,
  RULE_MAP,
  SEED_BOARDS,
  SEED_ROLES,
  SEED_RULES,
  buildSeedBoardSnapshot,
  normalizeBoardSnapshot,
  seedBoardId,
  seedRoleId,
  seedRuleId,
  summarizeCamps,
  validateBoardRoles,
  type DealerBoardRole,
  type DealerBoardSnapshot,
  type DealerRuntimeConfig,
} from './dealer.data'
import { asRecord, cleanBoardName, cleanName, clip, hasControlChars, pageArgs } from './dealer.util'

/** 运行配置字段 ↔ dealer_config 键（snake_case） */
const CONFIG_KEY_MAP: Record<keyof DealerRuntimeConfig, string> = {
  dealerEnabled: 'dealer_enabled',
  werewolfEnabled: 'werewolf_enabled',
  bettingEnabled: 'dealer_betting_enabled',
  winScore: 'win_score',
  loseScore: 'lose_score',
  dailyPlusCap: 'daily_plus_cap',
  dailyMinusCap: 'daily_minus_cap',
  betTiers: 'bet_tiers',
  betMultiplier: 'bet_multiplier',
  dailyStakeCap: 'daily_stake_cap',
  maxCandidates: 'max_candidates',
  wolfKnowEachOther: 'wolf_know_each_other',
  roomIdleCloseHours: 'room_idle_close_hours',
  roomMaxAgeHours: 'room_max_age_hours',
}

const RULE_CATEGORIES = ['beginner', 'host', 'role', 'board']
const CAMP_KEYS = ['wolf', 'good', 'other']
const CATEGORY_KEYS = ['divine', 'wolf', 'villager', 'other']
const BOARD_STATUSES = ['draft', 'published', 'offline']
const RULE_STATUSES = ['draft', 'published', 'offline']

function asBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') return v === '1' || v === 'true'
  return fallback
}

function asInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = Math.floor(Number(v))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function normalizeTiers(v: unknown, fallback: number[]): number[] {
  if (!Array.isArray(v)) return fallback.slice()
  const list = Array.from(
    new Set(
      v
        .map(x => Math.floor(Number(x)))
        .filter(x => Number.isFinite(x) && x >= 1 && x <= 500)
    )
  ).sort((a, b) => a - b)
  return list.length ? list.slice(0, 8) : fallback.slice()
}

export function runtimeFromRaw(raw: Record<string, unknown>): DealerRuntimeConfig {
  return {
    dealerEnabled: asBool(raw.dealer_enabled, true),
    werewolfEnabled: asBool(raw.werewolf_enabled, true),
    bettingEnabled: asBool(raw.dealer_betting_enabled, true),
    winScore: asInt(raw.win_score, 20, 0, 100),
    loseScore: asInt(raw.lose_score, 10, 0, 100),
    dailyPlusCap: asInt(raw.daily_plus_cap, 120, 0, 5000),
    dailyMinusCap: asInt(raw.daily_minus_cap, 60, 0, 5000),
    betTiers: normalizeTiers(raw.bet_tiers, [10, 30, 50, 100]),
    betMultiplier: 2,
    dailyStakeCap: asInt(raw.daily_stake_cap, 200, 0, 100000),
    maxCandidates: asInt(raw.max_candidates, 4, 0, 10),
    wolfKnowEachOther: asBool(raw.wolf_know_each_other, true),
    roomIdleCloseHours: asInt(raw.room_idle_close_hours, 2, 1, 72),
    roomMaxAgeHours: asInt(raw.room_max_age_hours, 24, 1, 168),
  }
}

/** 版型行 → 用户侧快照对象（含 ruleDocId 供规则链接） */
export function snapshotFromBoardRow(row: DealerBoard): DealerBoardSnapshot {
  const rawRoles = Array.isArray(row.rolesJson)
    ? (row.rolesJson as unknown as Array<Record<string, unknown>>)
    : []
  const roles: DealerBoardRole[] = rawRoles.map((r, index) => ({
    roleKey: String(r.roleKey || `role_${index}`).slice(0, 48),
    name: String(r.name || '未知身份').slice(0, 16),
    category: (CATEGORY_KEYS.includes(String(r.category)) ? String(r.category) : 'other') as DealerBoardRole['category'],
    camp: (CAMP_KEYS.includes(String(r.camp)) ? String(r.camp) : 'other') as DealerBoardRole['camp'],
    skillDesc: String(r.skillDesc || '').slice(0, 255),
    icon: String(r.icon || '🎭').slice(0, 8),
    sortWeight: 0,
    count: Math.max(1, Math.floor(Number(r.count) || 1)),
    isCustom: false,
  }))
  return {
    source: 'builtin',
    boardId: row.id,
    gameKey: row.gameKey,
    name: row.name,
    playerCount: row.playerCount,
    version: row.version,
    roles,
    camps: summarizeCamps(roles),
    ruleDocId: row.ruleDocId || null,
  }
}

function roleView(r: DealerRole) {
  return {
    roleKey: r.roleKey,
    name: r.name,
    category: r.category,
    categoryName: CATEGORY_NAMES[r.category as keyof typeof CATEGORY_NAMES] || '其他',
    camp: r.camp,
    campName: CAMP_NAMES[r.camp as keyof typeof CAMP_NAMES] || '其他',
    skillDesc: r.skillDesc || '',
    icon: r.icon || '🎭',
    sortWeight: r.sortWeight,
  }
}

function ruleSummary(doc: DealerRuleDoc) {
  return {
    id: doc.id,
    gameKey: doc.gameKey,
    title: doc.title,
    category: doc.category,
    categoryName: RULE_CATEGORY_NAMES[doc.category as keyof typeof RULE_CATEGORY_NAMES] || '其他',
    summary: doc.summary || '',
    pinned: !!doc.pinned,
    sortWeight: doc.sortWeight,
    publishedAt: doc.publishedAt ? doc.publishedAt.getTime() : 0,
    updatedAt: doc.updatedAt ? doc.updatedAt.getTime() : 0,
  }
}

function ruleDetailView(doc: DealerRuleDoc) {
  return {
    ...ruleSummary(doc),
    contentMd: doc.contentMd || '',
  }
}

@Injectable()
export class DealerCatalogService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  get db() {
    return this.prisma.client
  }

  async onModuleInit() {
    try {
      await this.ensureDefaults()
    } catch (err) {
      // 表未建或数据库暂不可用时不阻塞 Nest 启动；接口调用时正常报错
      console.error('[dealer] ensureDefaults failed:', err instanceof Error ? err.message : err)
    }
  }

  /* ======================== 配置 ======================== */

  async getRawConfigMap(): Promise<Record<string, unknown>> {
    const rows = await this.db.dealerConfig.findMany()
    const map: Record<string, unknown> = {}
    for (const row of rows) map[row.key] = row.value
    return map
  }

  async getRuntimeConfig(): Promise<DealerRuntimeConfig> {
    const map = await this.getRawConfigMap()
    const merged: Record<string, unknown> = { ...DEALER_DEFAULTS, ...map }
    return runtimeFromRaw(merged)
  }

  /** 管理端：更新运行配置（camelCase 字段），返回最新运行配置 */
  async updateRuntimeConfig(patchInput: unknown): Promise<DealerRuntimeConfig> {
    const patch = asRecord(patchInput)
    const updates: Array<{ key: string; value: Prisma.InputJsonValue }> = []
    const push = (field: keyof DealerRuntimeConfig, value: unknown) => {
      updates.push({ key: CONFIG_KEY_MAP[field], value: value as Prisma.InputJsonValue })
    }
    const has = (k: string) => Object.prototype.hasOwnProperty.call(patch, k)

    const boolFields: Array<keyof DealerRuntimeConfig> = [
      'dealerEnabled',
      'werewolfEnabled',
      'bettingEnabled',
      'wolfKnowEachOther',
    ]
    for (const f of boolFields) {
      if (has(f)) {
        if (typeof patch[f] !== 'boolean') {
          throw new DealerException(DEALER_CODES.BOARD_INVALID, `${f} 需为布尔值`)
        }
        push(f, patch[f])
      }
    }

    const intRules: Record<string, [number, number]> = {
      winScore: [0, 100],
      loseScore: [0, 100],
      dailyPlusCap: [0, 5000],
      dailyMinusCap: [0, 5000],
      dailyStakeCap: [0, 100000],
      maxCandidates: [0, 10],
      roomIdleCloseHours: [1, 72],
      roomMaxAgeHours: [1, 168],
    }
    for (const f of Object.keys(intRules)) {
      if (!has(f)) continue
      const n = Number(patch[f])
      const [min, max] = intRules[f]
      if (!Number.isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
        throw new DealerException(
          DEALER_CODES.BOARD_INVALID,
          `${f} 需为 ${min}-${max} 的整数`
        )
      }
      push(f as keyof DealerRuntimeConfig, n)
    }

    if (has('betTiers')) {
      const raw = patch.betTiers
      if (!Array.isArray(raw) || !raw.length) {
        throw new DealerException(DEALER_CODES.BET_INVALID_TIER, '投注档位至少保留 1 档')
      }
      if (raw.length > 8) {
        throw new DealerException(DEALER_CODES.BET_INVALID_TIER, '投注档位最多 8 档')
      }
      const tiers = raw.map(x => Number(x))
      for (const t of tiers) {
        if (!Number.isFinite(t) || Math.floor(t) !== t || t < 1 || t > 500) {
          throw new DealerException(DEALER_CODES.BET_INVALID_TIER, '投注档位需为 1-500 的整数')
        }
      }
      const uniq = Array.from(new Set(tiers)).sort((a, b) => a - b)
      if (uniq.length !== tiers.length) {
        throw new DealerException(DEALER_CODES.BET_INVALID_TIER, '投注档位不能重复')
      }
      push('betTiers', uniq)
    }

    if (has('betMultiplier') && Number(patch.betMultiplier) !== 2) {
      throw new DealerException(DEALER_CODES.BET_INVALID_TIER, '返还倍率固定为 2，不可修改')
    }
    if (has('betMultiplier')) push('betMultiplier', 2)

    for (const item of updates) {
      await this.db.dealerConfig.upsert({
        where: { key: item.key },
        create: { key: item.key, value: item.value },
        update: { value: item.value },
      })
    }
    return this.getRuntimeConfig()
  }

  /* ======================== 种子数据 ======================== */

  async ensureDefaults(): Promise<{ seededRoles: number; seededBoards: number; seededRules: number }> {
    const [roleCount, ruleCount, boardCount] = await Promise.all([
      this.db.dealerRole.count(),
      this.db.dealerRuleDoc.count(),
      this.db.dealerBoard.count(),
    ])
    let seededRoles = 0
    let seededRules = 0
    let seededBoards = 0

    // 配置默认项：缺哪个补哪个（不覆盖管理员已修改的值）
    const existingConfig = await this.getRawConfigMap()
    for (const [key, value] of Object.entries(DEALER_DEFAULTS)) {
      if (Object.prototype.hasOwnProperty.call(existingConfig, key)) continue
      await this.db.dealerConfig.create({
        data: { key, value: value as unknown as Prisma.InputJsonValue },
      })
    }

    if (roleCount === 0) {
      await this.db.dealerRole.createMany({
        data: SEED_ROLES.map(r => ({
          id: seedRoleId(r.roleKey),
          gameKey: 'werewolf',
          roleKey: r.roleKey,
          name: r.name,
          category: r.category,
          camp: r.camp,
          skillDesc: r.skillDesc,
          icon: r.icon,
          status: 'online',
          sortWeight: r.sortWeight,
        })),
      })
      seededRoles = SEED_ROLES.length
    }

    if (ruleCount === 0) {
      await this.db.dealerRuleDoc.createMany({
        data: SEED_RULES.map(r => ({
          id: seedRuleId(r.key),
          gameKey: 'werewolf',
          title: r.title,
          category: r.category,
          summary: r.summary,
          contentMd: r.contentMd,
          pinned: r.pinned,
          status: 'published',
          sortWeight: r.sortWeight,
          publishedAt: new Date(),
        })),
      })
      seededRules = SEED_RULES.length
    }

    if (boardCount === 0) {
      const docs = await this.db.dealerRuleDoc.findMany({ select: { id: true } })
      const docIds = new Set(docs.map(d => d.id))
      await this.db.dealerBoard.createMany({
        data: SEED_BOARDS.map(seed => {
          const snap = buildSeedBoardSnapshot(seed)
          const wanted = seed.ruleKey && RULE_MAP[seed.ruleKey] ? seedRuleId(seed.ruleKey) : null
          const ruleDocId = wanted && docIds.has(wanted) ? wanted : null
          return {
            id: seedBoardId(seed.key),
            gameKey: 'werewolf',
            name: seed.name,
            playerCount: seed.playerCount,
            rolesJson: snap.roles as unknown as Prisma.InputJsonValue,
            ruleDocId,
            status: 'published',
            sortWeight: seed.sortWeight,
            version: 1,
            createdBy: 'system',
          }
        }),
      })
      seededBoards = SEED_BOARDS.length
    }

    return { seededRoles, seededBoards, seededRules }
  }

  /* ======================== 用户侧只读目录 ======================== */

  async listPublishedRoles(gameKey = 'werewolf') {
    const rows = await this.db.dealerRole.findMany({
      where: { gameKey, status: 'online' },
      orderBy: [{ sortWeight: 'desc' }, { name: 'asc' }],
    })
    return rows.map(roleView)
  }

  async listPublishedBoards(gameKey = 'werewolf') {
    const rows = await this.db.dealerBoard.findMany({
      where: { gameKey, status: 'published' },
      orderBy: [{ sortWeight: 'desc' }, { updatedAt: 'desc' }],
    })
    return rows.map(row => ({
      ...snapshotFromBoardRow(row),
      id: row.id,
      sortWeight: row.sortWeight,
      updatedAt: row.updatedAt.getTime(),
    }))
  }

  async listPublishedRuleSummaries(gameKey = 'werewolf') {
    const rows = await this.db.dealerRuleDoc.findMany({
      where: { gameKey, status: 'published' },
      orderBy: [{ pinned: 'desc' }, { sortWeight: 'desc' }, { publishedAt: 'desc' }],
    })
    return rows.map(ruleSummary)
  }

  /** 房间 / 记录使用的内置版型快照；不存在或已下架抛 BOARD_INVALID */
  async getBoardSnapshot(boardId: string, gameKey = 'werewolf'): Promise<DealerBoardSnapshot> {
    const id = String(boardId || '').trim()
    if (!id) {
      throw new DealerException(DEALER_CODES.BOARD_INVALID, '请选择版型')
    }
    const row = await this.db.dealerBoard.findFirst({
      where: { id, gameKey, status: 'published' },
    })
    if (!row) {
      throw new DealerException(DEALER_CODES.BOARD_INVALID, '版型不存在或已下架')
    }
    return snapshotFromBoardRow(row)
  }

  /** 默认版型（创建房间未指定时）：排序最靠前的已发布版型 */
  async getDefaultBoardSnapshot(gameKey = 'werewolf'): Promise<DealerBoardSnapshot> {
    const row = await this.db.dealerBoard.findFirst({
      where: { gameKey, status: 'published' },
      orderBy: [{ sortWeight: 'desc' }, { updatedAt: 'desc' }],
    })
    if (row) return snapshotFromBoardRow(row)
    const seed = SEED_BOARDS[0]
    const snap = buildSeedBoardSnapshot(seed)
    return { ...snap, ruleDocId: seed.ruleKey && RULE_MAP[seed.ruleKey] ? seedRuleId(seed.ruleKey) : null }
  }

  /** 解析版型选择入参：内置版型 boardId 或 本地版型快照 */
  async resolveBoardPayload(body: unknown): Promise<DealerBoardSnapshot> {
    const src = asRecord(body)
    const source = String(src.source || (src.boardId || src.board_id ? 'builtin' : 'local'))
    if (source === 'builtin') {
      const boardId = String(src.boardId || src.board_id || '')
      return this.getBoardSnapshot(boardId)
    }
    const snap = normalizeBoardSnapshot(src.boardSnapshot || src.board_snapshot)
    if (!snap) {
      throw new DealerException(
        DEALER_CODES.BOARD_INVALID,
        '版型配置不合法：需 6-18 人、至少 1 名狼人阵营与 1 名好人阵营身份，且身份总数与人数一致'
      )
    }
    return snap
  }

  async getCatalog(gameKey = 'werewolf') {
    const [config, roles, boards, rules] = await Promise.all([
      this.getRuntimeConfig(),
      this.listPublishedRoles(gameKey),
      this.listPublishedBoards(gameKey),
      this.listPublishedRuleSummaries(gameKey),
    ])
    return {
      gameKey,
      version: Date.now(),
      config,
      roles,
      boards,
      rules,
    }
  }

  async listRules(query: Record<string, unknown> = {}) {
    const gameKey = String(query.game || query.gameKey || 'werewolf')
    const category = String(query.category || '')
    const q = String(query.q || '').trim()
    const where: Prisma.DealerRuleDocWhereInput = { gameKey, status: 'published' }
    if (category && RULE_CATEGORIES.includes(category)) where.category = category
    if (q) {
      where.OR = [{ title: { contains: q } }, { summary: { contains: q } }]
    }
    const rows = await this.db.dealerRuleDoc.findMany({
      where,
      orderBy: [{ pinned: 'desc' }, { sortWeight: 'desc' }, { publishedAt: 'desc' }],
    })
    return {
      list: rows.map(ruleSummary),
      categories: Object.keys(RULE_CATEGORY_NAMES).map(key => ({
        key,
        name: RULE_CATEGORY_NAMES[key as keyof typeof RULE_CATEGORY_NAMES],
      })),
    }
  }

  async getRuleDetail(id: string) {
    const row = await this.db.dealerRuleDoc.findFirst({
      where: { id: String(id || ''), status: 'published' },
    })
    if (!row) {
      throw new DealerException('DEALER_RULE_NOT_FOUND', '文档已下架或不存在', HttpStatus.NOT_FOUND)
    }
    return ruleDetailView(row)
  }

  /* ======================== 管理端：版型 ======================== */

  private async resolveBoardRolesInput(rawRoles: unknown, gameKey: string): Promise<DealerBoardRole[]> {
    const list = Array.isArray(rawRoles) ? rawRoles : []
    const out: DealerBoardRole[] = []
    for (const raw of list) {
      const r = asRecord(raw)
      const roleKey = clip(r.roleKey || r.role_key || '', 48).trim()
      let def: DealerRole | null = null
      if (roleKey) {
        def = await this.db.dealerRole.findFirst({ where: { gameKey, roleKey } })
      }
      const name = clip(r.name || def?.name || '', 16).trim()
      const camp = String(r.camp || def?.camp || '')
      const category = String(r.category || def?.category || '')
      const count = Math.floor(Number(r.count))
      if (!name || !roleKey || !CAMP_KEYS.includes(camp) || !CATEGORY_KEYS.includes(category)) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '身份配置不合法：请检查名称、角色键与阵营')
      }
      out.push({
        roleKey,
        name,
        category: category as DealerBoardRole['category'],
        camp: camp as DealerBoardRole['camp'],
        skillDesc: clip(r.skillDesc ?? def?.skillDesc ?? '', 200).trim(),
        icon: clip(r.icon || def?.icon || '🎭', 8),
        sortWeight: 0,
        count: Number.isFinite(count) ? count : 0,
        isCustom: false,
      })
    }
    return out
  }

  private validateBoardName(raw: unknown): string {
    const name = cleanBoardName(raw)
    if (name.length < 2 || name.length > 40 || hasControlChars(name)) {
      throw new DealerException(DEALER_CODES.BOARD_INVALID, '版型名称需为 2-40 个字符')
    }
    return name
  }

  async adminListBoards(query: Record<string, unknown> = {}) {
    const gameKey = String(query.game || query.gameKey || 'werewolf')
    const status = String(query.status || '')
    const q = String(query.q || '').trim()
    const where: Prisma.DealerBoardWhereInput = { gameKey, status: { not: 'deleted' } }
    if (status && BOARD_STATUSES.includes(status)) where.status = status
    if (q) where.name = { contains: q }
    const rows = await this.db.dealerBoard.findMany({
      where,
      orderBy: [{ sortWeight: 'desc' }, { updatedAt: 'desc' }],
    })
    return {
      list: rows.map(row => ({
        ...snapshotFromBoardRow(row),
        id: row.id,
        status: row.status,
        sortWeight: row.sortWeight,
        createdBy: row.createdBy,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
      })),
    }
  }

  async adminCreateBoard(body: unknown) {
    const src = asRecord(body)
    const gameKey = String(src.gameKey || src.game_key || 'werewolf')
    const name = this.validateBoardName(src.name)
    const playerCount = Math.floor(Number(src.playerCount ?? src.player_count))
    const dup = await this.db.dealerBoard.findFirst({
      where: { gameKey, name, status: { not: 'deleted' } },
    })
    if (dup) throw new DealerException(DEALER_CODES.BOARD_INVALID, '已存在同名版型')
    const roles = await this.resolveBoardRolesInput(src.roles ?? src.rolesJson ?? src.roles_json, gameKey)
    const check = validateBoardRoles(roles, playerCount)
    if (!check.ok) throw new DealerException(DEALER_CODES.BOARD_INVALID, check.msg || '版型配置不合法')
    const ruleDocIdRaw = src.ruleDocId ?? src.rule_doc_id ?? null
    let ruleDocId: string | null = null
    if (ruleDocIdRaw) {
      const doc = await this.db.dealerRuleDoc.findUnique({ where: { id: String(ruleDocIdRaw) } })
      ruleDocId = doc ? doc.id : null
    }
    const created = await this.db.dealerBoard.create({
      data: {
        id: 'drb_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        gameKey,
        name,
        playerCount,
        rolesJson: roles as unknown as Prisma.InputJsonValue,
        ruleDocId,
        status: 'published',
        sortWeight: Math.floor(Number(src.sortWeight ?? src.sort_weight ?? 0)) || 0,
        version: 1,
        createdBy: String(src.createdBy || 'admin'),
      },
    })
    return { ...snapshotFromBoardRow(created), id: created.id, status: created.status, sortWeight: created.sortWeight }
  }

  async adminUpdateBoard(id: string, body: unknown) {
    const row = await this.db.dealerBoard.findFirst({ where: { id, status: { not: 'deleted' } } })
    if (!row) throw new DealerException(DEALER_CODES.BOARD_INVALID, '版型不存在', HttpStatus.NOT_FOUND)
    const src = asRecord(body)
    const data: Prisma.DealerBoardUpdateInput = { version: { increment: 1 } }
    if (src.name !== undefined) {
      const name = this.validateBoardName(src.name)
      const dup = await this.db.dealerBoard.findFirst({
        where: { gameKey: row.gameKey, name, status: { not: 'deleted' }, id: { not: row.id } },
      })
      if (dup) throw new DealerException(DEALER_CODES.BOARD_INVALID, '已存在同名版型')
      data.name = name
    }
    const playerCount =
      src.playerCount !== undefined || src.player_count !== undefined
        ? Math.floor(Number(src.playerCount ?? src.player_count))
        : row.playerCount
    if (src.roles !== undefined || src.rolesJson !== undefined || src.roles_json !== undefined) {
      const roles = await this.resolveBoardRolesInput(
        src.roles ?? src.rolesJson ?? src.roles_json,
        row.gameKey
      )
      const check = validateBoardRoles(roles, playerCount)
      if (!check.ok) throw new DealerException(DEALER_CODES.BOARD_INVALID, check.msg || '版型配置不合法')
      data.rolesJson = roles as unknown as Prisma.InputJsonValue
      data.playerCount = playerCount
    } else if (playerCount !== row.playerCount) {
      const roles = Array.isArray(row.rolesJson)
        ? (row.rolesJson as unknown as Array<Record<string, unknown>>)
        : []
      const check = validateBoardRoles(roles, playerCount)
      if (!check.ok) throw new DealerException(DEALER_CODES.BOARD_INVALID, check.msg || '版型配置不合法')
      data.playerCount = playerCount
    }
    if (src.sortWeight !== undefined || src.sort_weight !== undefined) {
      data.sortWeight = Math.floor(Number(src.sortWeight ?? src.sort_weight)) || 0
    }
    if (src.ruleDocId !== undefined || src.rule_doc_id !== undefined) {
      const rawId = src.ruleDocId ?? src.rule_doc_id
      if (rawId) {
        const doc = await this.db.dealerRuleDoc.findUnique({ where: { id: String(rawId) } })
        data.ruleDocId = doc ? doc.id : null
      } else {
        data.ruleDocId = null
      }
    }
    const updated = await this.db.dealerBoard.update({ where: { id }, data })
    return { ...snapshotFromBoardRow(updated), id: updated.id, status: updated.status, sortWeight: updated.sortWeight }
  }

  async adminSetBoardStatus(id: string, body: unknown) {
    const row = await this.db.dealerBoard.findUnique({ where: { id } })
    if (!row || row.status === 'deleted') {
      throw new DealerException(DEALER_CODES.BOARD_INVALID, '版型不存在', HttpStatus.NOT_FOUND)
    }
    const src = asRecord(body)
    const status = String(src.status || '')
    if (!BOARD_STATUSES.includes(status)) {
      throw new DealerException(DEALER_CODES.BOARD_INVALID, '版型状态不合法')
    }
    const data: Prisma.DealerBoardUpdateInput = { status }
    if (src.sortWeight !== undefined || src.sort_weight !== undefined) {
      data.sortWeight = Math.floor(Number(src.sortWeight ?? src.sort_weight)) || 0
    }
    const updated = await this.db.dealerBoard.update({ where: { id }, data })
    return { id: updated.id, status: updated.status, sortWeight: updated.sortWeight }
  }

  /** 管理端删除内置版型：软删（历史房间与记录用快照，不受影响） */
  async adminDeleteBoard(id: string) {
    const row = await this.db.dealerBoard.findUnique({ where: { id } })
    if (!row || row.status === 'deleted') {
      throw new DealerException(DEALER_CODES.BOARD_INVALID, '版型不存在', HttpStatus.NOT_FOUND)
    }
    await this.db.dealerBoard.update({ where: { id }, data: { status: 'deleted' } })
    return { id, status: 'deleted' }
  }

  /* ======================== 管理端：身份库 ======================== */

  async adminListRoles(query: Record<string, unknown> = {}) {
    const gameKey = String(query.game || query.gameKey || 'werewolf')
    const category = String(query.category || '')
    const status = String(query.status || '')
    const q = String(query.q || '').trim()
    const where: Prisma.DealerRoleWhereInput = { gameKey }
    if (category && CATEGORY_KEYS.includes(category)) where.category = category
    if (status && ['online', 'offline'].includes(status)) where.status = status
    if (q) where.OR = [{ name: { contains: q } }, { roleKey: { contains: q } }]
    const rows = await this.db.dealerRole.findMany({
      where,
      orderBy: [{ sortWeight: 'desc' }, { name: 'asc' }],
    })
    return {
      list: rows.map(r => ({ ...roleView(r), id: r.id, status: r.status })),
      categories: CATEGORY_KEYS.map(key => ({ key, name: CATEGORY_NAMES[key as keyof typeof CATEGORY_NAMES] })),
    }
  }

  private validateRoleInput(body: unknown, partial = false): Record<string, unknown> {
    const src = asRecord(body)
    const out: Record<string, unknown> = {}
    if (!partial || src.roleKey !== undefined || src.role_key !== undefined) {
      const roleKey = String(src.roleKey ?? src.role_key ?? '').trim()
      if (!/^[a-z0-9_]{2,40}$/.test(roleKey)) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '角色键需为 2-40 位小写字母、数字或下划线')
      }
      out.roleKey = roleKey
    }
    if (!partial || src.name !== undefined) {
      const name = clip(src.name, 16).trim()
      if (name.length < 2 || name.length > 16 || hasControlChars(name)) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '角色名称需为 2-16 个字符')
      }
      out.name = name
    }
    if (!partial || src.camp !== undefined) {
      const camp = String(src.camp || '')
      if (!CAMP_KEYS.includes(camp)) throw new DealerException(DEALER_CODES.BOARD_INVALID, '阵营不合法')
      out.camp = camp
    }
    if (!partial || src.category !== undefined) {
      const category = String(src.category || '')
      if (!CATEGORY_KEYS.includes(category)) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '身份类别不合法')
      }
      out.category = category
    }
    if (src.skillDesc !== undefined || src.skill_desc !== undefined) {
      out.skillDesc = clip(src.skillDesc ?? src.skill_desc, 200).trim()
    }
    if (src.icon !== undefined) out.icon = clip(src.icon || '🎭', 8)
    if (src.status !== undefined) {
      const status = String(src.status)
      if (!['online', 'offline'].includes(status)) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '身份状态不合法')
      }
      out.status = status
    }
    if (src.sortWeight !== undefined || src.sort_weight !== undefined) {
      out.sortWeight = Math.floor(Number(src.sortWeight ?? src.sort_weight)) || 0
    }
    return out
  }

  async adminCreateRole(body: unknown) {
    const input = this.validateRoleInput(body, false)
    const gameKey = String(asRecord(body).gameKey || asRecord(body).game_key || 'werewolf')
    const dup = await this.db.dealerRole.findFirst({
      where: { gameKey, roleKey: String(input.roleKey) },
    })
    if (dup) throw new DealerException(DEALER_CODES.BOARD_INVALID, '角色键已存在')
    const created = await this.db.dealerRole.create({
      data: {
        id: seedRoleId(String(input.roleKey)),
        gameKey,
        roleKey: String(input.roleKey),
        name: String(input.name),
        category: String(input.category),
        camp: String(input.camp),
        skillDesc: String(input.skillDesc || ''),
        icon: String(input.icon || '🎭'),
        status: String(input.status || 'online'),
        sortWeight: Number(input.sortWeight || 0),
      },
    })
    return { ...roleView(created), id: created.id, status: created.status }
  }

  async adminUpdateRole(id: string, body: unknown) {
    const row = await this.db.dealerRole.findUnique({ where: { id } })
    if (!row) throw new DealerException(DEALER_CODES.BOARD_INVALID, '身份不存在', HttpStatus.NOT_FOUND)
    const input = this.validateRoleInput(body, true)
    if (input.roleKey !== undefined && input.roleKey !== row.roleKey) {
      const dup = await this.db.dealerRole.findFirst({
        where: { gameKey: row.gameKey, roleKey: String(input.roleKey), id: { not: row.id } },
      })
      if (dup) throw new DealerException(DEALER_CODES.BOARD_INVALID, '角色键已存在')
    }
    const updated = await this.db.dealerRole.update({
      where: { id },
      data: input as Prisma.DealerRoleUpdateInput,
    })
    return { ...roleView(updated), id: updated.id, status: updated.status }
  }

  async adminDeleteRole(id: string) {
    const row = await this.db.dealerRole.findUnique({ where: { id } })
    if (!row) throw new DealerException(DEALER_CODES.BOARD_INVALID, '身份不存在', HttpStatus.NOT_FOUND)
    await this.db.dealerRole.delete({ where: { id } })
    return { id, deleted: true }
  }

  /* ======================== 管理端：规则文档 ======================== */

  private validateRuleInput(body: unknown, partial = false): Record<string, unknown> {
    const src = asRecord(body)
    const out: Record<string, unknown> = {}
    if (!partial || src.title !== undefined) {
      const title = clip(src.title, 80).trim()
      if (title.length < 2 || title.length > 80 || hasControlChars(title)) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '文档标题需为 2-80 个字符')
      }
      out.title = title
    }
    if (!partial || src.category !== undefined) {
      const category = String(src.category || '')
      if (!RULE_CATEGORIES.includes(category)) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '文档分类不合法')
      }
      out.category = category
    }
    if (src.summary !== undefined) out.summary = clip(src.summary, 160).trim()
    if (!partial || src.contentMd !== undefined || src.content_md !== undefined) {
      const content = String(src.contentMd ?? src.content_md ?? '').trim()
      if (!content) throw new DealerException(DEALER_CODES.BOARD_INVALID, '文档正文不能为空')
      if (content.length > 60000) throw new DealerException(DEALER_CODES.BOARD_INVALID, '文档正文过长')
      out.contentMd = content
    }
    if (src.pinned !== undefined) out.pinned = !!src.pinned
    if (src.status !== undefined) {
      const status = String(src.status)
      if (!RULE_STATUSES.includes(status)) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '文档状态不合法')
      }
      out.status = status
    }
    if (src.sortWeight !== undefined || src.sort_weight !== undefined) {
      out.sortWeight = Math.floor(Number(src.sortWeight ?? src.sort_weight)) || 0
    }
    return out
  }

  private async assertPinnedLimit(pinned: boolean, excludeId?: string) {
    if (!pinned) return
    const where: Prisma.DealerRuleDocWhereInput = { pinned: true, status: 'published' }
    if (excludeId) where.id = { not: excludeId }
    const count = await this.db.dealerRuleDoc.count({ where })
    if (count >= 3) {
      throw new DealerException(DEALER_CODES.BOARD_INVALID, '置顶文档最多 3 篇，请先取消其他置顶')
    }
  }

  async adminListRules(query: Record<string, unknown> = {}) {
    const gameKey = String(query.game || query.gameKey || 'werewolf')
    const category = String(query.category || '')
    const status = String(query.status || '')
    const q = String(query.q || '').trim()
    const where: Prisma.DealerRuleDocWhereInput = { gameKey }
    if (category && RULE_CATEGORIES.includes(category)) where.category = category
    if (status && RULE_STATUSES.includes(status)) where.status = status
    if (q) where.OR = [{ title: { contains: q } }, { summary: { contains: q } }]
    const rows = await this.db.dealerRuleDoc.findMany({
      where,
      orderBy: [{ pinned: 'desc' }, { sortWeight: 'desc' }, { updatedAt: 'desc' }],
    })
    return {
      list: rows.map(r => ({
        ...ruleDetailView(r),
        status: r.status,
        createdAt: r.createdAt.getTime(),
      })),
      categories: RULE_CATEGORIES.map(key => ({
        key,
        name: RULE_CATEGORY_NAMES[key as keyof typeof RULE_CATEGORY_NAMES],
      })),
    }
  }

  async adminCreateRule(body: unknown) {
    const input = this.validateRuleInput(body, false)
    const gameKey = String(asRecord(body).gameKey || asRecord(body).game_key || 'werewolf')
    const pinned = !!input.pinned
    const status = String(input.status || 'published')
    if (pinned && status === 'published') await this.assertPinnedLimit(true)
    const created = await this.db.dealerRuleDoc.create({
      data: {
        id: 'drd_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        gameKey,
        title: String(input.title),
        category: String(input.category),
        summary: String(input.summary || ''),
        contentMd: String(input.contentMd),
        pinned: pinned && status === 'published',
        status,
        sortWeight: Number(input.sortWeight || 0),
        publishedAt: status === 'published' ? new Date() : null,
      },
    })
    return { ...ruleDetailView(created), status: created.status, createdAt: created.createdAt.getTime() }
  }

  async adminUpdateRule(id: string, body: unknown) {
    const row = await this.db.dealerRuleDoc.findUnique({ where: { id } })
    if (!row) throw new DealerException('DEALER_RULE_NOT_FOUND', '文档不存在', HttpStatus.NOT_FOUND)
    const input = this.validateRuleInput(body, true)
    const nextStatus = String(input.status ?? row.status)
    const nextPinned = input.pinned !== undefined ? !!input.pinned : !!row.pinned
    if (nextPinned && nextStatus === 'published') {
      await this.assertPinnedLimit(true, row.id)
    }
    const data: Prisma.DealerRuleDocUpdateInput = { ...(input as Prisma.DealerRuleDocUpdateInput) }
    if (nextStatus !== 'published') data.pinned = false
    if (input.status === 'published' && !row.publishedAt) data.publishedAt = new Date()
    const updated = await this.db.dealerRuleDoc.update({ where: { id }, data })
    return { ...ruleDetailView(updated), status: updated.status, createdAt: updated.createdAt.getTime() }
  }

  async adminDeleteRule(id: string) {
    const row = await this.db.dealerRuleDoc.findUnique({ where: { id } })
    if (!row) throw new DealerException('DEALER_RULE_NOT_FOUND', '文档不存在', HttpStatus.NOT_FOUND)
    await this.db.dealerRuleDoc.delete({ where: { id } })
    return { id, deleted: true }
  }
}
