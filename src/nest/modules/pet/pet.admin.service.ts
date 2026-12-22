/**
 * 管理端：配置 / 用户查询 / 统计 / 内容审核
 * 回包统一 { code, msg, data }，x-admin-key 校验
 */
import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import config from '../../../config/publish-config'
import { PrismaService } from '../../prisma/prisma.service'
import { LogsService } from '../logs/logs.service'
import {
  AIRDROP_FIXED_TYPES,
  PET_CONFIG_DEFAULTS,
  PET_ITEMS,
  PET_SKINS,
  TRAVEL_DURATIONS,
} from './pet.constants'
import type { PetItem } from './pet.constants'
import { PetCoreService } from './pet.core.service'
import { dayKey, genId, repairEconomyPrizes, todayDateOnly } from './pet.util'

const CONFIG_GROUPS = ['base', 'travel', 'economy', 'gomoku', 'skin', 'switch']

@Injectable()
export class PetAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logs: LogsService,
    private readonly core: PetCoreService
  ) {}

  private get db() {
    return this.prisma.client
  }

  private ok(data: unknown) {
    return { code: 0, msg: 'ok', data: data ?? {} }
  }

  private fail(code: number, msg: string) {
    return { code, msg, data: {} }
  }

  checkAdminKey(key: unknown): boolean {
    return typeof key === 'string' && key.length > 0 && key === config.admin_key
  }

  private async ensureConfig(group: string) {
    const exist = await this.db.petConfig.findUnique({ where: { key: group } })
    if (exist) return exist
    return this.db.petConfig.create({
      data: { key: group, value: (PET_CONFIG_DEFAULTS[group] || {}) as Prisma.InputJsonValue },
    })
  }

  async getConfigs(group?: string) {
    const groups = group ? [group] : CONFIG_GROUPS
    const out: Record<string, unknown> = {}
    for (const g of groups) {
      if (!CONFIG_GROUPS.includes(g)) continue
      const row = await this.ensureConfig(g)
      // 合并默认配置，确保新增配置项无需重建数据库即可展示并生效
      const merged = { ...(PET_CONFIG_DEFAULTS[g] || {}), ...(row.value as Record<string, unknown>) }
      if (g === 'travel' && Array.isArray(merged.durations)) {
        merged.durations = merged.durations.map((raw) => {
          const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
          const fallback = TRAVEL_DURATIONS.find(d => d.key === item.key)
          return { ...fallback, ...item, growth: item.growth ?? fallback?.growth ?? 3 }
        })
      }
      if (g === 'economy') {
        // 食物价格统一由道具管理维护，隐藏历史遗留的 feedPrices 字段
        delete merged.feedPrices
        out[g] = repairEconomyPrizes(merged)
      } else {
        out[g] = merged
      }
    }
    return this.ok({ group: group || 'all', config: out })
  }

  private validateConfig(group: string, value: Record<string, unknown>, itemKeys: Set<string>): string {
    const isNumber = (input: unknown) =>
      input !== null && input !== '' && Number.isFinite(Number(input))
    if (group === 'economy') {
      const airdropMode = value.airdropMode === undefined ? 'pool' : String(value.airdropMode)
      if (airdropMode !== 'pool' && airdropMode !== 'fixed') return '空投发放方式不合法'
      const pools = [
        { key: 'lotteryPrizes', label: '抽奖', requirePool: true, isAirdrop: false },
        { key: 'airdropPrizes', label: '空投', requirePool: airdropMode !== 'fixed', isAirdrop: true },
      ] as const
      for (const { key, label, requirePool, isAirdrop } of pools) {
        const list = value[key]
        if (list === undefined) {
          if (requirePool) return `${label}奖池不能为空`
          continue
        }
        if (!Array.isArray(list)) return `${label}奖池格式不合法`
        if (!list.length) {
          if (requirePool) return `${label}奖池不能为空`
          continue
        }
        const keys = new Set<string>()
        let total = 0
        for (const raw of list) {
          if (!raw || typeof raw !== 'object') return `${label}奖池格式不合法`
          const prize = raw as Record<string, unknown>
          const prizeKey = String(prize.key ?? '').trim()
          if (!prizeKey) return `${label}奖池标识不能为空`
          if (keys.has(prizeKey)) return `${label}奖池标识 ${prizeKey} 重复`
          keys.add(prizeKey)
          const name = String(prize.name ?? '').trim()
          if (!name) return `${label}奖池名称不能为空`
          if (/\uFFFD|\?{2,}/.test(name)) return `${label}奖池名称包含乱码，请修正`
          const type = String(prize.type || '')
          if (!['coin', 'item', 'growth'].includes(type)) return `${label}奖池奖励类型不合法`
          const rewardValue = Number(prize.value)
          if (!isNumber(prize.value) || !Number.isInteger(rewardValue) || rewardValue < 0) {
            return `${label}奖池奖励数值必须为非负整数`
          }
          if (type === 'item') {
            const itemKey = String(prize.itemKey || '').trim()
            if (!itemKey) return `${label}奖池的道具奖励必须填写道具标识`
            if (!itemKeys.has(itemKey)) {
              return `${label}奖池道具 ${itemKey} 不存在`
            }
          }
          if (isAirdrop && prize.stock !== undefined && prize.stock !== null && prize.stock !== '') {
            const stock = Number(prize.stock)
            if (!isNumber(prize.stock) || !Number.isInteger(stock) || stock < 0) {
              return '空投奖池每日数量必须为非负整数（0 表示不限量）'
            }
          }
          if (requirePool) {
            const prob = Number(prize.prob)
            if (!isNumber(prize.prob) || prob <= 0 || prob > 100) {
              return `${label}奖池概率必须在 0-100 之间`
            }
            total += prob
          }
        }
        if (requirePool && Math.abs(total - 100) > 0.000001) {
          return `${label}概率合计必须为 100，当前为 ${Number(total.toFixed(6))}`
        }
      }
      if (airdropMode === 'fixed') {
        const fixed = value.airdropFixed
        if (!fixed || typeof fixed !== 'object') return '请配置空投固定奖励'
        const f = fixed as Record<string, unknown>
        const type = String(f.type || '')
        if (!(AIRDROP_FIXED_TYPES as readonly string[]).includes(type)) {
          return '空投固定奖励类型不合法'
        }
        const amount = Number(f.value)
        if (!isNumber(f.value) || !Number.isInteger(amount) || amount <= 0) {
          return '空投固定奖励数量必须为正整数'
        }
        if (type === 'item' && !itemKeys.has(String(f.itemKey || ''))) {
          return '空投固定奖励道具不存在'
        }
      }
      const critChance = Number(value.critChance)
      if (value.critChance !== undefined && (!isNumber(critChance) || critChance < 0 || critChance > 1)) {
        return '暴击概率必须在 0-1 之间'
      }
    }
    if (group === 'travel') {
      if (value.destinations !== undefined) {
        if (!Array.isArray(value.destinations) || !value.destinations.length) return '目的地列表不能为空'
        const keys = new Set<string>()
        for (const raw of value.destinations) {
          const item = raw as Record<string, unknown>
          const key = String(item?.key || '').trim()
          if (!key || !String(item?.name || '').trim()) return '目的地标识与名称不能为空'
          if (keys.has(key)) return `目的地标识 ${key} 重复`
          keys.add(key)
        }
      }
      if (value.durations !== undefined) {
        if (!Array.isArray(value.durations) || value.durations.length !== 4) {
          return '出游必须配置四档时长'
        }
        for (const item of value.durations as Array<Record<string, unknown>>) {
          if (!item || !String(item.key || '').trim() || !String(item.name || '').trim()) {
            return '出游档位标识与名称不能为空'
          }
          const minutes = Number(item.minutes)
          if (!isNumber(minutes) || minutes <= 0) return '出游时长必须大于 0'
          for (const field of ['stamina', 'coinBase', 'growth'] as const) {
            const number = Number(item[field])
            if (!isNumber(number) || number < 0) return '出游体力、金币与成长值不能为负数'
          }
          const prob = Number(item.itemProb)
          if (!isNumber(prob) || prob < 0 || prob > 1) return '道具掉落率必须在 0-1 之间'
        }
      }
    }
    if (group === 'gomoku') {
      const winRate = Number(value.winRate)
      if (value.winRate !== undefined && (!isNumber(winRate) || winRate <= 0 || winRate > 1)) {
        return '胜者结算比例必须在 0-1 之间'
      }
      if (value.bets !== undefined) {
        const bets = value.bets
        if (!Array.isArray(bets) || !bets.length || bets.some((v) => {
          const number = Number(v)
          return !isNumber(number) || !Number.isInteger(number) || number <= 0
        })) {
          return '押注档位必须为正整数数组'
        }
      }
      if (value.botTiers !== undefined) {
        const tiers = value.botTiers
        if (!Array.isArray(tiers) || tiers.length !== 3) {
          return '机器人档位必须配置 3 档（简单/中等/困难）'
        }
        const difficulties = new Set<string>()
        for (const raw of tiers) {
          const tier = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
          const bet = Number(tier.bet)
          if (!isNumber(tier.bet) || !Number.isInteger(bet) || bet <= 0) {
            return '机器人档位押注金额必须为正整数'
          }
          const difficulty = String(tier.difficulty || '')
          if (!['easy', 'medium', 'hard'].includes(difficulty)) {
            return '机器人档位难度必须为简单/中等/困难'
          }
          if (difficulties.has(difficulty)) return '机器人档位难度不能重复'
          difficulties.add(difficulty)
        }
      }
    }
    return ''
  }

  async updateConfig(group: string, body: Record<string, unknown>) {
    if (!CONFIG_GROUPS.includes(group)) return this.fail(400, '未知配置分组')
    const rawValue = (body.value && typeof body.value === 'object' ? body.value : body) as Record<
      string,
      unknown
    >
    // economy 组的奖池名称若带历史乱码，先按 key/类型回退默认中文名再校验
    const value = group === 'economy' ? repairEconomyPrizes(rawValue) : rawValue
    if (group === 'economy') delete value.feedPrices
    const { list: itemList } = await this.core.loadItemState()
    const error = this.validateConfig(group, value, new Set(itemList.map(i => i.itemKey)))
    if (error) return this.fail(400, error)
    await this.db.petConfig.upsert({
      where: { key: group },
      create: { key: group, value: value as Prisma.InputJsonValue },
      update: { value: value as Prisma.InputJsonValue },
    })
    this.logs.writeLog('pet.admin.config', 'admin', `/api/pet/admin/config?group=${group}`, {
      action: 'update',
      group,
      value,
    })
    return this.ok({ group, value })
  }

  async users(query: Record<string, unknown>) {
    const page = Math.min(100000, Math.max(1, Number(query.page) || 1))
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20))
    const keyword = String(query.keyword || '').trim()
    const where: Record<string, unknown> = {}
    if (keyword) {
      const matched = await this.db.user.findMany({
        where: { name: { contains: keyword } },
        select: { id: true },
        take: 200,
      })
      where.OR = [
        { name: { contains: keyword } },
        ...(matched.length ? [{ userId: { in: matched.map(u => u.id) } }] : []),
      ]
    }
    const [total, pets] = await Promise.all([
      this.db.pet.count({ where }),
      this.db.pet.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])
    const ids = pets.map(p => p.userId)
    const [users, wallets] = await Promise.all([
      ids.length ? this.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, phone: true } }) : [],
      ids.length ? this.db.petWallet.findMany({ where: { userId: { in: ids } } }) : [],
    ])
    const userMap: Record<string, { name: string; phone: string }> = {}
    for (const u of users) userMap[String(u.id)] = { name: u.name || '', phone: u.phone || '' }
    const walletMap: Record<string, number> = {}
    for (const w of wallets) walletMap[String(w.userId)] = w.coins
    return this.ok({
      list: pets.map(p => ({
        userId: String(p.userId),
        userName: (userMap[String(p.userId)] || {}).name || '',
        phone: (userMap[String(p.userId)] || {}).phone || '',
        petId: p.id,
        petName: p.name,
        species: p.species,
        level: p.level,
        growth: p.growth,
        winPoints: p.winPoints,
        stamina: p.stamina,
        status: p.status,
        coins: walletMap[String(p.userId)] || 0,
        adoptAt: p.adoptAt,
      })),
      total,
      page,
      pageSize,
    })
  }

  async userDetail(userId: bigint) {
    const [pet, wallet, inventory, bonds, matches, ledger, events, unlocks] = await Promise.all([
      this.db.pet.findUnique({ where: { userId } }),
      this.db.petWallet.findUnique({ where: { userId } }),
      this.db.petInventory.findMany({ where: { userId } }),
      this.db.petFriend.findMany({
        where: { OR: [{ userAId: userId }, { userBId: userId }] },
        orderBy: { updatedAt: 'desc' },
      }),
      this.db.petGomokuMatch.findMany({
        where: { OR: [{ blackUserId: userId }, { whiteUserId: userId }] },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      this.db.petCoinLedger.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.db.petEventLog.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.db.petSkinUnlock.findMany({ where: { userId } }),
    ])
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, phone: true, avatar: true, status: true },
    })
    return this.ok({
      user: user
        ? {
            id: String(user.id),
            name: user.name || '',
            phone: user.phone || '',
            avatar: user.avatar || '',
            status: user.status || '',
          }
        : null,
      pet: pet
        ? {
            id: pet.id,
            name: pet.name,
            species: pet.species,
            skinKey: pet.skinKey,
            level: pet.level,
            growth: pet.growth,
            winPoints: pet.winPoints,
            stamina: pet.stamina,
            intimacy: pet.intimacy,
            status: pet.status,
            adoptAt: pet.adoptAt,
            privacyVisit: pet.privacyVisit,
          }
        : null,
      wallet: wallet
        ? {
            coins: wallet.coins,
            lastCollectAt: wallet.lastCollectAt,
            shieldUntil: wallet.shieldUntil,
            lotteryPity: wallet.lotteryPity,
          }
        : null,
      inventory: inventory.map(i => ({ itemKey: i.itemKey, qty: i.qty })),
      skins: unlocks.map(u => u.skinKey),
      bonds: bonds.map(b => ({
        id: b.id,
        userAId: String(b.userAId),
        userBId: String(b.userBId),
        status: b.status,
        streakDays: b.streakDays,
        lastMutualDay: b.lastMutualDay,
        bondedAt: b.bondedAt,
      })),
      matches: matches.map(m => ({
        id: m.id,
        bet: m.bet,
        status: m.status,
        winnerUserId: m.winnerUserId ? String(m.winnerUserId) : null,
        finishReason: m.finishReason,
        createdAt: m.createdAt,
      })),
      ledger: ledger.map(l => ({
        id: l.id,
        delta: l.delta,
        balanceAfter: l.balanceAfter,
        source: l.source,
        remark: l.remark,
        createdAt: l.createdAt,
      })),
      events: events.map(e => ({
        id: e.id,
        type: e.type,
        title: e.title,
        createdAt: e.createdAt,
      })),
    })
  }

  async stats(query: Record<string, unknown>) {
    const end = String(query.end || dayKey())
    const startDefault = dayKey(-6)
    const start = String(query.start || startDefault)
    const toDate = (s: string) => {
      const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s)
      if (!m) return todayDateOnly()
      return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    }
    const startDate = toDate(start)
    const endDate = toDate(end)
    const rangeStart = new Date(startDate.getTime() - 8 * 3600000)
    const rangeEnd = new Date(endDate.getTime() + 16 * 3600000)
    const [rows, petTotal, walletTotal, eventToday, bondPairs, starRows, skinRows, skinDefs] = await Promise.all([
      this.db.petDailyStat.findMany({
        where: { date: { gte: startDate, lte: endDate } },
        orderBy: { date: 'asc' },
      }),
      this.db.pet.count(),
      this.db.petWallet.aggregate({ _sum: { coins: true } }),
      this.db.petEventLog.count({ where: { createdAt: { gte: new Date(Date.now() - 86400000) } } }),
      this.db.petFriend.count({ where: { status: 'bonded' } }),
      this.db.partyStarTrans.findMany({
        where: { source: 'pet_exchange', createdAt: { gte: rangeStart, lt: rangeEnd } },
        select: { amount: true, createdAt: true },
      }),
      this.db.petSkinUnlock.findMany({
        where: { unlockedAt: { gte: rangeStart, lt: rangeEnd } },
        select: { skinKey: true, unlockedAt: true },
      }),
      this.db.petSkin.findMany({ select: { skinKey: true, name: true } }),
    ])
    const summary = rows.reduce(
      (acc, r) => {
        acc.petUsers += r.petUsers
        acc.newAdoptions += r.newAdoptions
        acc.interactions += r.interactions
        acc.coinProduce += r.coinProduce
        acc.coinConsume += r.coinConsume
        acc.gomokuMatches += r.gomokuMatches
        acc.starExchange += r.starExchange
        acc.coinFromStar += r.coinFromStar
        return acc
      },
      {
        petUsers: 0,
        newAdoptions: 0,
        interactions: 0,
        coinProduce: 0,
        coinConsume: 0,
        gomokuMatches: 0,
        starExchange: 0,
        coinFromStar: 0,
      }
    )
    type DailyRow = {
      date: Date
      petUsers: number
      newAdoptions: number
      interactions: number
      coinProduce: number
      coinConsume: number
      gomokuMatches: number
      starExchange: number
      coinFromStar: number
      starConsumed: number
      skinUnlocks: number
    }
    const daily: Record<string, DailyRow> = {}
    const emptyDay = (key: string): DailyRow => ({
      date: new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(4, 6)) - 1, Number(key.slice(6, 8)))),
      petUsers: 0,
      newAdoptions: 0,
      interactions: 0,
      coinProduce: 0,
      coinConsume: 0,
      gomokuMatches: 0,
      starExchange: 0,
      coinFromStar: 0,
      starConsumed: 0,
      skinUnlocks: 0,
    })
    for (const row of rows) {
      daily[dayKey(0, row.date)] = { ...row, starConsumed: 0, skinUnlocks: 0 }
    }
    let starConsumed = 0
    for (const row of starRows) {
      const key = dayKey(0, row.createdAt)
      daily[key] ||= emptyDay(key)
      // 流水 amount 为负数（支出），取反得到实际消耗星光
      const spent = -row.amount
      daily[key].starConsumed += spent
      starConsumed += spent
    }
    const skinCounts: Record<string, number> = Object.fromEntries(PET_SKINS.map(s => [s.skinKey, 0]))
    for (const row of skinRows) {
      const key = dayKey(0, row.unlockedAt)
      daily[key] ||= emptyDay(key)
      daily[key].skinUnlocks += 1
      skinCounts[row.skinKey] = (skinCounts[row.skinKey] || 0) + 1
    }
    const skinNames = new Map<string, string>(PET_SKINS.map(s => [s.skinKey, s.name]))
    for (const row of skinDefs) skinNames.set(row.skinKey, row.name)
    const list = Object.keys(daily).sort().map(key => daily[key])
    return this.ok({
      summary: {
        ...summary,
        petTotal,
        coinCirculation: walletTotal._sum.coins || 0,
        event24h: eventToday,
        bondPairs,
        starConsumed,
        skinUnlocks: skinRows.length,
      },
      list,
      skins: Object.entries(skinCounts)
        .map(([skinKey, unlockCount]) => ({ skinKey, name: skinNames.get(skinKey) || skinKey, unlockCount }))
        .sort((a, b) => b.unlockCount - a.unlockCount || a.skinKey.localeCompare(b.skinKey)),
      start,
      end,
    })
  }

  async audit(query: Record<string, unknown>) {
    const page = Math.min(100000, Math.max(1, Number(query.page) || 1))
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20))
    const where: Record<string, unknown> = {}
    if (typeof query.status === 'string' && query.status) where.status = query.status
    if (typeof query.keyword === 'string' && query.keyword) where.content = { contains: query.keyword }
    const [total, rows] = await Promise.all([
      this.db.petAudit.count({ where }),
      this.db.petAudit.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])
    return this.ok({
      list: rows.map(r => ({
        id: r.id,
        userId: String(r.userId),
        petId: r.petId,
        type: r.type,
        content: r.content,
        status: r.status,
        handledBy: r.handledBy,
        note: r.note,
        createdAt: r.createdAt,
      })),
      total,
      page,
      pageSize,
    })
  }

  async handleAudit(id: string, body: Record<string, unknown>) {
    const row = await this.db.petAudit.findUnique({ where: { id } })
    if (!row) return this.fail(404, '审核记录不存在')
    const action = String(body.action || '')
    if (action !== 'approve' && action !== 'reject') return this.fail(400, '动作不合法')
    const status = action === 'approve' ? 'approved' : 'rejected'
    let newName = ''
    if (action === 'reject') {
      newName = String(body.newName || '').trim()
      if (!/^[\u4e00-\u9fa5a-zA-Z0-9_·]{1,12}$/.test(newName)) {
        return this.fail(400, '请提供 1-12 位的合规新名字')
      }
      await this.db.pet.updateMany({ where: { id: row.petId }, data: { name: newName } })
    }
    await this.db.petAudit.update({
      where: { id },
      data: {
        status,
        handledBy: 'admin',
        note: action === 'reject' ? `强制改名：${newName}` : '审核通过',
      },
    })
    this.logs.writeLog('pet.admin.audit', 'admin', `/api/pet/admin/audit/${id}`, {
      action,
      auditId: id,
      userId: String(row.userId),
      petId: row.petId,
      oldName: row.content,
      newName: newName || null,
    })
    return this.ok({ id, status, newName })
  }

  /** 审核上报（供小程序举报/后台补录） */
  async createAudit(body: Record<string, unknown>) {
    const userId = String(body.userId || '')
    if (!/^\d+$/.test(userId)) return this.fail(400, 'userId 不合法')
    const pet = await this.db.pet.findUnique({ where: { userId: BigInt(userId) } })
    if (!pet) return this.fail(404, '宠物不存在')
    const row = await this.db.petAudit.create({
      data: {
        id: genId(),
        userId: BigInt(userId),
        petId: pet.id,
        type: String(body.type || 'report'),
        content: String(body.content || pet.name).slice(0, 64),
      },
    })
    return this.ok({ id: row.id })
  }

  /* ---------- 道具管理 ---------- */
  private readonly ITEM_KEY_RE = /^[a-z][a-z0-9_]{1,31}$/

  private parseItemNumber(
    raw: unknown,
    label: string,
    fallback: number
  ): { value: number; error?: undefined } | { value?: never; error: string } {
    if (raw === undefined) return { value: fallback }
    if (raw === null || raw === '') return { error: `${label}不能为空` }
    const num = Number(raw)
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
      return { error: `${label}必须为非负整数` }
    }
    return { value: num }
  }

  private mergeItemInput(
    base: PetItem,
    body: Record<string, unknown>,
    isCreate: boolean
  ): { item?: PetItem; error?: string } {
    const item: PetItem = { ...base }
    if (body.name !== undefined) {
      const name = String(body.name ?? '').trim()
      if (!name) return { error: '道具名称不能为空' }
      if (name.length > 16) return { error: '道具名称不能超过 16 个字' }
      item.name = name
    }
    if (body.emoji !== undefined) {
      const emoji = String(body.emoji ?? '').trim()
      if (!emoji) return { error: '道具图标不能为空' }
      if (emoji.length > 8) return { error: '道具图标最多 8 个字符' }
      item.emoji = emoji
    }
    const numberFields: Array<{ key: keyof PetItem; label: string }> = [
      { key: 'price', label: '价格' },
      { key: 'growth', label: '成长值' },
      { key: 'stamina', label: '体力值' },
      { key: 'intimacy', label: '亲密度' },
      { key: 'bonusGrowth', label: '额外成长值' },
      { key: 'bonusIntimacy', label: '额外亲密度' },
      { key: 'sort', label: '排序' },
    ]
    for (const { key, label } of numberFields) {
      if (body[key] === undefined) continue
      const parsed = this.parseItemNumber(body[key], label, Number(item[key]) || 0)
      if (parsed.error) return { error: parsed.error }
      ;(item as unknown as Record<string, unknown>)[key] = parsed.value as number
    }
    if (body.status !== undefined) {
      const status = Number(body.status)
      if (status !== 0 && status !== 1) return { error: '状态只能为上架或下架' }
      item.status = status
    }
    if (body.favoriteSpecies !== undefined) {
      const favorite = String(body.favoriteSpecies ?? '')
      if (!['', 'cat', 'dog'].includes(favorite)) return { error: '本命宠物只能为猫咪或狗狗' }
      item.favoriteSpecies = favorite as PetItem['favoriteSpecies']
    }
    if (body.desc !== undefined) {
      const desc = String(body.desc ?? '').trim()
      if (desc.length > 120) return { error: '道具描述不能超过 120 个字' }
      item.desc = desc
    }
    if (isCreate) {
      if (!item.name) return { error: '道具名称不能为空' }
      if (!item.emoji) return { error: '道具图标不能为空' }
    }
    return { item }
  }

  async items() {
    const { list } = await this.core.loadItemState()
    return this.ok({ list })
  }

  async createItem(body: Record<string, unknown>) {
    const itemKey = String(body.itemKey ?? '').trim()
    if (!this.ITEM_KEY_RE.test(itemKey)) {
      return this.fail(400, '道具标识需以小写字母开头，仅含小写字母、数字与下划线（2-32 位）')
    }
    const { list, removed } = await this.core.loadItemState()
    if (list.some(item => item.itemKey === itemKey)) {
      return this.fail(400, `道具标识 ${itemKey} 已存在`)
    }
    const maxSort = list.reduce((max, item) => Math.max(max, item.sort), 0)
    const base: PetItem = {
      itemKey,
      name: '',
      emoji: '',
      price: 0,
      growth: 0,
      stamina: 0,
      intimacy: 0,
      favoriteSpecies: '',
      bonusGrowth: 0,
      bonusIntimacy: 0,
      desc: '',
      status: 1,
      sort: maxSort + 1,
    }
    const { item, error } = this.mergeItemInput(base, body, true)
    if (error || !item) return this.fail(400, error || '道具配置不合法')
    const nextList = [...list, item].sort((a, b) => a.sort - b.sort || a.itemKey.localeCompare(b.itemKey))
    const nextRemoved = removed.filter(key => key !== itemKey)
    await this.core.saveItemState(nextList, nextRemoved)
    this.logs.writeLog('pet.admin.items', 'admin', '/api/pet/admin/items', {
      action: 'create',
      item,
    })
    return this.ok({ item })
  }

  async updateItem(itemKey: string, body: Record<string, unknown>) {
    const { list, removed } = await this.core.loadItemState()
    const index = list.findIndex(item => item.itemKey === itemKey)
    if (index < 0) return this.fail(404, '道具不存在')
    if (body.itemKey !== undefined && String(body.itemKey).trim() !== itemKey) {
      return this.fail(400, '道具标识不可修改')
    }
    const { item, error } = this.mergeItemInput(list[index], body, false)
    if (error || !item) return this.fail(400, error || '道具配置不合法')
    const nextList = [...list]
    nextList[index] = item
    nextList.sort((a, b) => a.sort - b.sort || a.itemKey.localeCompare(b.itemKey))
    await this.core.saveItemState(nextList, removed)
    this.logs.writeLog('pet.admin.items', 'admin', `/api/pet/admin/items/${itemKey}`, {
      action: 'update',
      itemKey,
      changes: body,
    })
    return this.ok({ item })
  }

  async deleteItem(itemKey: string) {
    const { list, removed } = await this.core.loadItemState()
    const exist = list.find(item => item.itemKey === itemKey)
    if (!exist) return this.fail(404, '道具不存在')
    const economy = await this.core.getConfig('economy')
    const prizePools = [economy.lotteryPrizes, economy.airdropPrizes]
    const inPool = prizePools.some(
      pool =>
        Array.isArray(pool) &&
        pool.some(
          (prize: unknown) =>
            prize &&
            typeof prize === 'object' &&
            (prize as Record<string, unknown>).type === 'item' &&
            String((prize as Record<string, unknown>).itemKey || '') === itemKey
        )
    )
    const fixed = economy.airdropFixed
    const inFixed =
      fixed &&
      typeof fixed === 'object' &&
      (fixed as Record<string, unknown>).type === 'item' &&
      String((fixed as Record<string, unknown>).itemKey || '') === itemKey
    if (inPool || inFixed) {
      return this.fail(400, '该道具正在抽奖或空投奖励中使用，请先从奖池中移除')
    }
    const nextList = list.filter(item => item.itemKey !== itemKey)
    const isDefault = PET_ITEMS.some(item => item.itemKey === itemKey)
    const nextRemoved = isDefault
      ? Array.from(new Set([...removed, itemKey]))
      : removed.filter(key => key !== itemKey)
    await this.core.saveItemState(nextList, nextRemoved)
    this.logs.writeLog('pet.admin.items', 'admin', `/api/pet/admin/items/${itemKey}`, {
      action: 'delete',
      itemKey,
      item: exist,
    })
    return this.ok({ itemKey })
  }

  /** 皮肤配置读写（复用 pet_config.skin 组） */
  async skins() {
    const rows = await this.db.petSkin.findMany({ orderBy: { sort: 'asc' } })
    const list = rows.length
      ? rows.map(r => ({
          skinKey: r.skinKey,
          species: r.species,
          name: r.name,
          unlockType: r.unlockType,
          unlockValue: r.unlockValue,
          copywriting: r.copywriting,
          status: r.status,
          sort: r.sort,
        }))
      : PET_SKINS.map(s => ({ ...s, status: 1 }))
    return this.ok({ list })
  }

  async updateSkin(skinKey: string, body: Record<string, unknown>) {
    const exist = await this.db.petSkin.findUnique({ where: { skinKey } })
    const data = {
      name: typeof body.name === 'string' ? body.name.slice(0, 32) : undefined,
      unlockValue: body.unlockValue === undefined ? undefined : Number(body.unlockValue) || 0,
      copywriting: typeof body.copywriting === 'string' ? body.copywriting.slice(0, 255) : undefined,
      status: body.status === undefined ? undefined : Number(body.status) ? 1 : 0,
      sort: body.sort === undefined ? undefined : Number(body.sort) || 0,
    }
    if (exist) {
      await this.db.petSkin.update({ where: { skinKey }, data })
    } else {
      const meta = PET_SKINS.find(s => s.skinKey === skinKey)
      if (!meta) return this.fail(404, '皮肤不存在')
      await this.db.petSkin.create({
        data: {
          id: genId(),
          skinKey,
          species: meta.species,
          name: data.name || meta.name,
          unlockType: meta.unlockType,
          unlockValue: data.unlockValue ?? meta.unlockValue,
          copywriting: data.copywriting || meta.copywriting,
          status: data.status ?? 1,
          sort: data.sort ?? meta.sort,
        },
      })
    }
    this.logs.writeLog('pet.admin.skin', 'admin', `/api/pet/admin/skin/${skinKey}`, {
      action: exist ? 'update' : 'create',
      skinKey,
      changes: body,
    })
    return this.ok({ skinKey })
  }
}
