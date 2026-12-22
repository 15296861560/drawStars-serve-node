/**
 * 宠物域核心服务：档案 / 钱包 / 成长 / 体力 / 金币账本 / 皮肤判定 / 足迹 / 配置 / 结伴列表
 * - 所有资产写操作在调用方事务内执行（db 参数为 Prisma.TransactionClient 或 PrismaClient）
 * - 体力求值惰性结算，金币待领取按 30 分钟步进（上限 300）
 */
import { Injectable } from '@nestjs/common'
import type { Pet, PetWallet, Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import {
  COIN_PENDING_CAP,
  COIN_PENDING_STEP_MS,
  COIN_PENDING_STEP_VALUE,
  EVENT_TITLES,
  FRIEND_LIMIT,
  MAX_LEVEL,
  PET_CONFIG_DEFAULTS,
  PET_ITEMS,
  PET_SKINS,
  normalizePetItem,
  STAMINA_DECAY_MS,
  STAMINA_DECAY_VALUE,
  STAMINA_STEP_MS,
  STAMINA_STEP_VALUE,
  growthNeed,
  staminaCapOf,
} from './pet.constants'
import type { PetItem } from './pet.constants'
import { PetException } from './pet.exception'
import { PET_CODES } from './pet.constants'
import {
  dayKey,
  genId,
  inventoryView,
  parseUserId,
  petView,
  repairEconomyPrizes,
  walletView,
} from './pet.util'
import { pushUser } from './pet.ws'

export type DbLike = Prisma.TransactionClient

@Injectable()
export class PetCoreService {
  constructor(private readonly prisma: PrismaService) {}

  get db() {
    return this.prisma.client
  }

  /* ---------- 身份 ---------- */
  uidOf(auth: Record<string, unknown> | null | undefined): bigint {
    const uid = parseUserId(auth as { uid?: unknown })
    if (!uid) {
      throw new PetException(PET_CODES.NO_PET, '登录状态已失效，请重新登录', 401)
    }
    return uid
  }

  /* ---------- 配置 ---------- */
  async getConfig(group: string): Promise<Record<string, unknown>> {
    const row = await this.db.petConfig.findUnique({ where: { key: group } })
    const base = PET_CONFIG_DEFAULTS[group] || {}
    const stored = row && row.value && typeof row.value === 'object' ? (row.value as object) : {}
    const merged = { ...base, ...stored }
    return group === 'economy' ? repairEconomyPrizes(merged) : merged
  }

  async getConfigs(groups: string[]): Promise<Record<string, Record<string, unknown>>> {
    const out: Record<string, Record<string, unknown>> = {}
    for (const g of groups) out[g] = await this.getConfig(g)
    return out
  }

  /* ---------- 道具配置 ---------- */
  /**
   * 读取道具完整状态（含下架道具，供管理端维护）。
   * 存储于 pet_config.items = { list, removed }；旧数据缺失时按默认字典补齐，
   * removed 记录被删除的默认道具标识，防止默认项被合并复活。
   */
  async loadItemState(): Promise<{ list: PetItem[]; removed: string[] }> {
    const defaults = PET_ITEMS.map((item, index) => normalizePetItem(item, index)!).filter(Boolean)
    const row = await this.db.petConfig.findUnique({ where: { key: 'items' } })
    const stored =
      row && row.value && typeof row.value === 'object' && !Array.isArray(row.value)
        ? (row.value as Record<string, unknown>)
        : {}
    const removed = Array.isArray(stored.removed)
      ? stored.removed.map(v => String(v)).filter(Boolean)
      : []
    let list: PetItem[]
    if (Array.isArray(stored.list)) {
      const storedList = stored.list
        .map((raw, index) => normalizePetItem(raw, index))
        .filter((item): item is PetItem => Boolean(item))
      const map = new Map(storedList.map(item => [item.itemKey, item]))
      for (const item of defaults) {
        if (!map.has(item.itemKey) && !removed.includes(item.itemKey)) {
          map.set(item.itemKey, item)
        }
      }
      list = [...map.values()]
    } else {
      list = defaults.filter(item => !removed.includes(item.itemKey))
    }
    list.sort((a, b) => a.sort - b.sort || a.itemKey.localeCompare(b.itemKey))
    return { list, removed: removed.filter(key => !list.some(item => item.itemKey === key)) }
  }

  async saveItemState(list: PetItem[], removed: string[]) {
    const value = { list, removed } as unknown as Prisma.InputJsonValue
    await this.db.petConfig.upsert({
      where: { key: 'items' },
      create: { key: 'items', value },
      update: { value },
    })
  }

  /** 运行时可用道具（默认过滤下架项） */
  async listItems(includeDisabled = false): Promise<PetItem[]> {
    const { list } = await this.loadItemState()
    return includeDisabled ? list : list.filter(item => item.status !== 0)
  }

  async findItemConfig(itemKey: string, includeDisabled = false): Promise<PetItem | null> {
    const list = await this.listItems(includeDisabled)
    return list.find(item => item.itemKey === itemKey) || null
  }

  /* ---------- 档案 ---------- */
  async getPet(userId: bigint): Promise<Pet | null> {
    return this.db.pet.findUnique({ where: { userId } })
  }

  async requirePet(userId: bigint): Promise<Pet> {
    const pet = await this.getPet(userId)
    if (!pet) throw new PetException(PET_CODES.NO_PET, '还没有领养宠物')
    return pet
  }

  async requireIdlePet(userId: bigint): Promise<Pet> {
    const pet = await this.settleTravel(await this.settleStamina(await this.requirePet(userId)))
    if (pet.status === 'traveling') {
      throw new PetException(PET_CODES.TRAVELING, '宠物正在出游，先等它回来吧')
    }
    return pet
  }

  async getUserName(userId: bigint): Promise<string> {
    const u = await this.db.user.findUnique({ where: { id: userId }, select: { name: true } })
    return (u && u.name) || '星旅人'
  }

  async getUserNames(ids: bigint[]): Promise<Record<string, string>> {
    if (!ids.length) return {}
    const rows = await this.db.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    })
    const map: Record<string, string> = {}
    for (const r of rows) map[String(r.id)] = r.name || '星旅人'
    return map
  }

  /* ---------- 钱包 ---------- */
  async getWallet(userId: bigint): Promise<PetWallet> {
    const exist = await this.db.petWallet.findUnique({ where: { userId } })
    if (exist) return exist
    // 并发首帧请求可能同时判定“不存在”，upsert 避免撞主键
    return this.db.petWallet.upsert({
      where: { userId },
      create: { userId, coins: 0, lastCollectAt: new Date() },
      update: {},
    })
  }

  async getInventory(userId: bigint) {
    const rows = await this.db.petInventory.findMany({
      where: { userId },
      orderBy: { itemKey: 'asc' },
    })
    if (!rows.length) return []
    return inventoryView(rows)
  }

  pendingCoins(wallet: PetWallet, now = Date.now()): { pending: number; nextCoinIn: number } {
    const elapsed = now - new Date(wallet.lastCollectAt).getTime()
    if (elapsed < COIN_PENDING_STEP_MS) {
      return { pending: 0, nextCoinIn: Math.ceil((COIN_PENDING_STEP_MS - elapsed) / 1000) }
    }
    const steps = Math.floor(elapsed / COIN_PENDING_STEP_MS)
    const pending = Math.min(COIN_PENDING_CAP, steps * COIN_PENDING_STEP_VALUE)
    const rem = elapsed % COIN_PENDING_STEP_MS
    return { pending, nextCoinIn: Math.ceil((COIN_PENDING_STEP_MS - rem) / 1000) }
  }

  /** 事务内加/扣金币并写账本；扣减为负时余额不足抛业务码 */
  async addCoins(
    db: DbLike,
    userId: bigint,
    delta: number,
    source: string,
    refId?: string | null,
    remark = ''
  ): Promise<PetWallet> {
    if (!Number.isFinite(delta) || delta === 0) return this.getWallet(userId)
    const wallet = await db.petWallet.upsert({
      where: { userId },
      create: { userId, coins: Math.max(0, delta), lastCollectAt: new Date() },
      update: { coins: { increment: delta } },
    })
    if (wallet.coins < 0) {
      throw new PetException(PET_CODES.COIN_NOT_ENOUGH, '金币不够啦，去攒一点吧')
    }
    await db.petCoinLedger.create({
      data: {
        id: genId(),
        userId,
        delta,
        balanceAfter: wallet.coins,
        source,
        refId: refId || null,
        remark,
      },
    })
    return wallet
  }

  async grantItem(db: DbLike, userId: bigint, itemKey: string, qty: number) {
    if (!qty || qty <= 0) return
    await db.petInventory.upsert({
      where: { userId_itemKey: { userId, itemKey } },
      create: { id: genId(), userId, itemKey, qty },
      update: { qty: { increment: qty } },
    })
  }

  async consumeItem(db: DbLike, userId: bigint, itemKey: string, qty = 1): Promise<boolean> {
    const row = await db.petInventory.findUnique({
      where: { userId_itemKey: { userId, itemKey } },
    })
    if (!row || row.qty < qty) return false
    await db.petInventory.update({
      where: { userId_itemKey: { userId, itemKey } },
      data: { qty: { decrement: qty } },
    })
    return true
  }

  /* ---------- 体力 ---------- */
  /**
   * 体力惰性结算（读档/写操作前调用），恢复与消耗各走独立锚点整步推进（余数保留）：
   * - 自然恢复：每 10 分钟 +5，补足但不超上限（staminaUpdatedAt 按 10 分钟整步推进）
   * - 定时消耗：每 2 小时 -80（宠物日常代谢，出游中照常结算），地板 0（staminaDecayAt 按 2 小时整步推进）
   * - 双锚点保证消耗不因高频读档而丢失：即使每分钟读一次，2 小时边界一到照样扣减
   */
  async settleStamina(pet: Pet): Promise<Pet> {
    const now = Date.now()
    const last = new Date(pet.staminaUpdatedAt).getTime()
    const steps = Math.max(0, Math.floor((now - last) / STAMINA_STEP_MS))
    const decayAt = new Date(pet.staminaDecayAt).getTime()
    const decaySteps = Math.max(0, Math.floor((now - decayAt) / STAMINA_DECAY_MS))
    if (steps === 0 && decaySteps === 0) return pet
    const cap = staminaCapOf(pet.level)
    const stamina = Math.max(
      0,
      Math.min(cap, pet.stamina + steps * STAMINA_STEP_VALUE) - decaySteps * STAMINA_DECAY_VALUE
    )
    return this.db.pet.update({
      where: { id: pet.id },
      data: {
        stamina,
        ...(steps > 0 ? { staminaUpdatedAt: new Date(last + steps * STAMINA_STEP_MS) } : {}),
        ...(decaySteps > 0
          ? { staminaDecayAt: new Date(decayAt + decaySteps * STAMINA_DECAY_MS) }
          : {}),
      },
    })
  }

  /* ---------- 出游状态（惰性结算） ---------- */
  /**
   * 出游到期惰性结算：到期后宠物回家变 returned（待领取包裹），
   * 无进行中出游记录时兜底回 idle，避免状态永久卡在 traveling
   */
  async settleTravel(pet: Pet): Promise<Pet> {
    if (pet.status !== 'traveling') return pet
    const row = await this.db.petTravel.findFirst({
      where: { userId: pet.userId, status: { in: ['traveling', 'finished'] } },
      orderBy: { createdAt: 'desc' },
    })
    const ended = !row || new Date(row.endsAt).getTime() <= Date.now()
    if (!ended) return pet
    if (row && row.status === 'traveling') {
      await this.db.petTravel.update({ where: { id: row.id }, data: { status: 'finished' } })
    }
    return this.db.pet.update({
      where: { id: pet.id },
      data: { status: row ? 'returned' : 'idle' },
    })
  }

  async spendStamina(db: DbLike, pet: Pet, amount: number): Promise<Pet> {
    const cap = staminaCapOf(pet.level)
    const settled = pet.stamina > cap ? cap : pet.stamina
    if (settled < amount) {
      throw new PetException(PET_CODES.STAMINA_NOT_ENOUGH, '体力不足，休息一会儿再来')
    }
    return db.pet.update({
      where: { id: pet.id },
      data: { stamina: { decrement: amount } },
    })
  }

  /* ---------- 成长 ---------- */
  async applyGrowth(db: DbLike, pet: Pet, delta: number) {
    let level = pet.level
    let growth = pet.growth
    let winPoints = pet.winPoints
    let levelUp = false
    if (delta > 0) {
      if (level >= MAX_LEVEL) {
        winPoints += delta
      } else {
        growth += delta
        while (level < MAX_LEVEL && growth >= growthNeed(level)) {
          growth -= growthNeed(level)
          level += 1
          levelUp = true
        }
        if (level >= MAX_LEVEL) {
          winPoints += growth
          growth = 0
        }
      }
    }
    const updated = await db.pet.update({
      where: { id: pet.id },
      data: { level, growth, winPoints },
    })
    return { pet: updated, levelUp }
  }

  /* ---------- 足迹 ---------- */
  async addEvent(
    userId: bigint,
    type: string,
    title?: string,
    payload?: Record<string, unknown>
  ) {
    try {
      await this.db.petEventLog.create({
        data: {
          id: genId(),
          userId,
          type,
          title: title || EVENT_TITLES[type] || type,
          payloadJson: payload ? (payload as object) : undefined,
        },
      })
    } catch {
      /* 足迹失败不影响主流程 */
    }
  }

  /* ---------- 站内通知 ---------- */
  async addNotification(
    userId: bigint,
    type: string,
    title: string,
    content = '',
    payload?: Record<string, unknown>
  ) {
    try {
      await this.db.petNotification.create({
        data: {
          id: genId(),
          userId,
          type,
          title,
          content: content || null,
          payloadJson: payload ? (payload as object) : undefined,
        },
      })
    } catch {
      /* 通知落库失败不影响主流程 */
    }
  }

  async listEvents(userId: bigint, type: string, page: number, pageSize: number, skip: number) {
    const where: Record<string, unknown> = { userId }
    if (type) where.type = type
    const [total, rows] = await Promise.all([
      this.db.petEventLog.count({ where }),
      this.db.petEventLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
    ])
    return {
      list: rows.map(r => ({
        id: r.id,
        type: r.type,
        title: r.title,
        payload: r.payloadJson || null,
        createdAt: r.createdAt,
        timeText: r.createdAt,
      })),
      total,
      page,
      pageSize,
    }
  }

  /* ---------- 结伴列表 ---------- */
  async bondList(userId: bigint) {
    const today = dayKey()
    const bonds = await this.db.petFriend.findMany({
      where: {
        status: { in: ['streak', 'bonded'] },
        OR: [{ userAId: userId }, { userBId: userId }],
      },
      orderBy: { updatedAt: 'desc' },
    })
    const otherIds = bonds.map(b => (b.userAId === userId ? b.userBId : b.userAId))
    const pets = otherIds.length
      ? await this.db.pet.findMany({ where: { userId: { in: otherIds } } })
      : []
    const names = await this.getUserNames(otherIds)
    const petMap: Record<string, Pet> = {}
    for (const p of pets) petMap[String(p.userId)] = p
    return bonds.map(b => {
      const other = b.userAId === userId ? b.userBId : b.userAId
      const pet = petMap[String(other)]
      return {
        userId: String(other),
        name: names[String(other)] || '星旅人',
        petName: pet ? pet.name : '',
        species: pet ? pet.species : 'cat',
        level: pet ? pet.level : 1,
        streakDays: b.streakDays,
        status: b.status,
        buffActive: b.buffDay === today,
        bondedAt: b.bondedAt,
      }
    })
  }

  /* ---------- 皮肤统计 / 解锁 ---------- */
  async skinStats(userId: bigint, pet?: Pet | null) {
    const target = pet || (await this.getPet(userId))
    const [bondCount, travelCount, feedCount, friendFeedCount, gomokuWins] = await Promise.all([
      this.db.petFriend.count({
        where: {
          status: { in: ['streak', 'bonded'] },
          OR: [{ userAId: userId }, { userBId: userId }],
        },
      }),
      this.db.petTravel.count({ where: { userId, status: 'claimed' } }),
      this.db.petFeedLog.count({ where: { ownerUserId: userId } }),
      this.db.petFriendFeed.count({ where: { fromUserId: userId } }),
      this.db.petGomokuMatch.count({ where: { winnerUserId: userId, status: 'finished' } }),
    ])
    return {
      level: target ? target.level : 1,
      bond_count: bondCount,
      travel_count: travelCount,
      feed_count: feedCount,
      friend_feed: friendFeedCount,
      gomoku_win: gomokuWins,
      default: 1,
    }
  }

  /** 检查并写入解锁，返回新解锁皮肤 key */
  async checkSkins(userId: bigint, pet?: Pet | null): Promise<string[]> {
    const stats = await this.skinStats(userId, pet)
    const owned = await this.db.petSkinUnlock.findMany({ where: { userId } })
    const ownedSet = new Set(owned.map(o => o.skinKey))
    const unlocked: string[] = []
    for (const skin of PET_SKINS) {
      if (ownedSet.has(skin.skinKey)) continue
      const value = (stats as Record<string, number>)[skin.unlockType] || 0
      if (value < skin.unlockValue) continue
      try {
        await this.db.petSkinUnlock.create({
          data: { id: genId(), userId, skinKey: skin.skinKey },
        })
        unlocked.push(skin.skinKey)
        await this.addEvent(userId, 'skin_unlock', `解锁了新样子：${skin.name}`, {
          skinKey: skin.skinKey,
        })
        pushUser(userId, 'pet.skin_unlock', { skinKey: skin.skinKey, name: skin.name })
      } catch {
        /* 唯一键并发冲突忽略 */
      }
    }
    return unlocked
  }

  /* ---------- 聚合快照 ---------- */
  async meSnapshot(userId: bigint, star?: { balance: number; todayUsed: number; limit: number }) {
    const pet = await this.settleTravel(await this.settleStamina(await this.requirePet(userId)))
    const wallet = await this.getWallet(userId)
    const inventory = await this.getInventory(userId)
    const itemsAll = await this.listItems()
    const configs = await this.getConfigs(['base', 'economy', 'travel', 'switch'])
    const today = dayKey()
    const [feedToday, bonds] = await Promise.all([
      this.db.petFeedLog.count({ where: { ownerUserId: userId, feedDay: today } }),
      this.bondList(userId),
    ])
    const { pending, nextCoinIn } = this.pendingCoins(wallet)
    return {
      pet: petView(pet),
      wallet: walletView(wallet),
      inventory,
      items: itemsAll.map(i => ({
        ...i,
        favorite: Boolean(i.favoriteSpecies) && i.favoriteSpecies === pet.species,
        qty: (inventory.find(x => x.itemKey === i.itemKey) || { qty: 0 }).qty,
      })),
      buff: { bonds, limit: FRIEND_LIMIT, active: bonds.some(b => b.buffActive) },
      pendingCoins: pending,
      nextCoinIn,
      feedToday,
      feedLimit: Number((configs.base as Record<string, unknown>).feedDailyLimit) || 6,
      staminaCap: staminaCapOf(pet.level),
      config: configs,
      star: star || null,
    }
  }
}
