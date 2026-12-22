/**
 * 金币钱包 / 定时金币 / 护盾 / 星光兑换 / 抽奖 / 空投 / 金币账本
 */
import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { PetItem } from './pet.constants'
import { PetCoreService } from './pet.core.service'
import { PetException } from './pet.exception'
import {
  AIRDROP_FIXED_TYPES,
  AIRDROP_MODE_FIXED,
  AIRDROP_PRIZES,
  COIN_PENDING_CAP,
  LOTTERY_COST,
  LOTTERY_DAILY_LIMIT,
  LOTTERY_PITY_LIMIT,
  LOTTERY_PRIZES,
  PET_CODES,
  VOUCHER_ITEM_KEY,
  VOUCHER_ITEM_NAME,
} from './pet.constants'
import { dayKey, genId, petView, pickWeighted, walletView } from './pet.util'
import { pushUser } from './pet.ws'

type Prize = {
  key: string
  name: string
  type: string
  value: number
  prob: number
  pityValue: number
  itemKey?: string
  /** 空投奖池每日限量：0 表示不限量 */
  stock?: number
}

/** 管理端可配置奖池；格式异常时回退默认配置 */
function normalizePrizes(raw: unknown, fallback: readonly any[]): Prize[] {
  const source = Array.isArray(raw) && raw.length ? raw : fallback
  return source
    .map((p: any) => ({
      key: String(p.key || ''),
      name: String(p.name || ''),
      type: String(p.type || 'coin'),
      value: Number(p.value) || 0,
      prob: Number(p.prob) || 0,
      pityValue: Number(p.pityValue) || 0,
      ...(p.itemKey ? { itemKey: String(p.itemKey) } : {}),
      ...(p.stock !== undefined ? { stock: Math.max(0, Math.floor(Number(p.stock) || 0)) } : {}),
    }))
    .filter(p => p.key && p.name && p.prob > 0)
}

/** 空投固定奖励配置 → 统一奖品对象；配置缺失/非法时返回 null */
function fixedAirdropPrize(
  config: Record<string, unknown>,
  items: PetItem[]
): Prize | null {
  const raw =
    config.airdropFixed && typeof config.airdropFixed === 'object'
      ? (config.airdropFixed as Record<string, unknown>)
      : {}
  const type = String(raw.type || '')
  if (!(AIRDROP_FIXED_TYPES as readonly string[]).includes(type)) return null
  const value = Math.floor(Number(raw.value) || 0)
  if (value <= 0) return null
  if (type === 'item') {
    const item = items.find(i => i.itemKey === String(raw.itemKey || ''))
    if (!item) return null
    return {
      key: 'airdrop_fixed',
      name: `${item.name} ×${value}`,
      type: 'item',
      value,
      prob: 100,
      pityValue: 0,
      itemKey: item.itemKey,
    }
  }
  if (type === 'voucher') {
    return {
      key: 'airdrop_fixed',
      name: `${VOUCHER_ITEM_NAME} ×${value}`,
      type: 'voucher',
      value,
      prob: 100,
      pityValue: 0,
      itemKey: VOUCHER_ITEM_KEY,
    }
  }
  return {
    key: 'airdrop_fixed',
    name: `${value} 金币`,
    type: 'coin',
    value,
    prob: 100,
    pityValue: 0,
  }
}

/** 统计当日空投流水各奖品已发放数量 */
function countUsedPrizeKeys(logs: Array<{ prizeJson: unknown }>): Record<string, number> {
  const used: Record<string, number> = {}
  for (const log of logs) {
    const prize =
      log.prizeJson && typeof log.prizeJson === 'object'
        ? (log.prizeJson as Record<string, unknown>)
        : {}
    const key = String(prize.key || '')
    if (key) used[key] = (used[key] || 0) + 1
  }
  return used
}

function prizeNameOfLog(prizeJson: unknown): string {
  if (!prizeJson || typeof prizeJson !== 'object') return ''
  return String((prizeJson as Record<string, unknown>).name || '')
}

/** 过滤当日仍有库存的空投奖品（stock 为 0 表示不限量） */
function availableAirdropPrizes(pool: Prize[], used: Record<string, number>): Prize[] {
  return pool.filter(p => {
    const stock = Number(p.stock) || 0
    return stock <= 0 || (used[p.key] || 0) < stock
  })
}

/** 抽奖保底：累计 10 次未出 ≥100 等值，第 10 次必出 100 金币 */
function drawPrize(list: Prize[], pity: number) {
  if (pity >= LOTTERY_PITY_LIMIT - 1) {
    return list.find(p => p.key === 'coin_100') || list.find(p => p.pityValue >= 100) || list[0]
  }
  return pickWeighted(list)
}

@Injectable()
export class PetWalletService {
  constructor(private readonly core: PetCoreService) {}

  /** 星光权威账：与小程序其他页面一致，读 party_profile.star_val（client_key = tk_<uid>） */
  private starClientKey(userId: bigint) {
    return `tk_${userId}`
  }

  private async starSummary(userId: bigint) {
    const profile = await this.core.db.partyProfile.findUnique({
      where: { clientKey: this.starClientKey(userId) },
      select: { starVal: true },
    })
    const wallet = await this.core.getWallet(userId)
    const config = await this.core.getConfig('economy')
    const today = dayKey()
    const used = wallet.exchangeDay === today ? wallet.exchangeStar : 0
    const rate = Number(config.exchangeRate) || 100
    const limit = Number(config.exchangeStarDaily) || 20
    const balance = profile?.starVal || 0
    return {
      balance,
      todayUsed: used,
      limit,
      exchangeRate: rate,
      canExchangeStar: Math.max(0, Math.min(balance, limit - used)),
    }
  }

  async wallet(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const wallet = await this.core.getWallet(userId)
    const config = await this.core.getConfig('economy')
    const today = dayKey()
    const pending = this.core.pendingCoins(wallet)
    const star = await this.starSummary(userId)
    const mode = config.airdropMode === AIRDROP_MODE_FIXED ? AIRDROP_MODE_FIXED : 'pool'
    const [claimedLog, voucherRow, itemConfigs] = await Promise.all([
      this.core.db.petAirdropLog.findUnique({
        where: { userId_airdropDay: { userId, airdropDay: today } },
      }),
      this.core.db.petInventory.findUnique({
        where: { userId_itemKey: { userId, itemKey: VOUCHER_ITEM_KEY } },
      }),
      mode === AIRDROP_MODE_FIXED ? this.core.listItems(true) : Promise.resolve([]),
    ])
    const claimed = wallet.airdropDay === today || Boolean(claimedLog)
    let rewardName = ''
    let soldOut = false
    if (claimed) {
      rewardName = prizeNameOfLog(claimedLog?.prizeJson)
    } else if (mode === AIRDROP_MODE_FIXED) {
      rewardName = fixedAirdropPrize(config, itemConfigs)?.name || ''
    } else {
      const todayLogs = await this.core.db.petAirdropLog.findMany({
        where: { airdropDay: today },
        select: { prizeJson: true },
      })
      const used = countUsedPrizeKeys(todayLogs)
      soldOut =
        availableAirdropPrizes(normalizePrizes(config.airdropPrizes, AIRDROP_PRIZES), used)
          .length === 0
    }
    return {
      coins: wallet.coins,
      pendingCoins: pending.pending,
      cap: Number(config.collectCap) || COIN_PENDING_CAP,
      nextCoinIn: pending.nextCoinIn,
      shieldUntil: wallet.shieldUntil,
      shieldActive: Boolean(wallet.shieldUntil && new Date(wallet.shieldUntil).getTime() > Date.now()),
      crit: {
        chance: Number(config.critChance) || 0.1,
        count: wallet.critDay === today ? wallet.critCount : 0,
        max: Number(config.critMaxPerDay) || 3,
      },
      lottery: {
        cost: Number(config.lotteryCost) || LOTTERY_COST,
        count: wallet.lotteryDay === today ? wallet.lotteryCount : 0,
        limit: Number(config.lotteryDailyLimit) || LOTTERY_DAILY_LIMIT,
        pity: wallet.lotteryPity,
        pityLimit: LOTTERY_PITY_LIMIT,
      },
      airdrop: {
        claimed,
        mode,
        rewardName,
        soldOut,
      },
      vouchers: voucherRow?.qty || 0,
      star,
      exchangeRate: star.exchangeRate,
      today,
    }
  }

  async collect(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const wallet = await this.core.getWallet(userId)
    const { pending } = this.core.pendingCoins(wallet)
    if (pending <= 0) {
      return { collected: 0, crit: false, coins: wallet.coins, pending: 0 }
    }
    const today = dayKey()
    const config = await this.core.getConfig('economy')
    let critCount = wallet.critDay === today ? wallet.critCount : 0
    const maxCrit = Number(config.critMaxPerDay) || 3
    let crit = false
    if (critCount < maxCrit) {
      const chance = Number(config.critChance) || 0.1
      crit = Math.random() < chance
    }
    if (crit) critCount += 1
    const total = crit ? pending * 2 : pending
    const updated = await this.core.db.$transaction(async tx => {
      const w = await this.core.addCoins(tx, userId, total, crit ? 'collect_crit' : 'collect', null, '定时金币')
      return tx.petWallet.update({
        where: { userId },
        data: { lastCollectAt: new Date(), critDay: today, critCount },
      })
    })
    await this.core.addEvent(userId, 'collect', crit ? `暴击领取 ${total} 金币` : `领取了 ${total} 金币`)
    if (crit) pushUser(userId, 'pet.coin_crit', { coins: total })
    return { collected: total, crit, coins: updated.coins, pending: 0 }
  }

  async shield(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const wallet = await this.core.getWallet(userId)
    const config = await this.core.getConfig('economy')
    const cost = Number(config.shieldCost) || 50
    const hours = Number(config.shieldHours) || 24
    const maxDays = Number(config.shieldMaxDays) || 7
    if (wallet.coins < cost) throw new PetException(PET_CODES.COIN_NOT_ENOUGH, '金币不够买护盾')
    const now = Date.now()
    const base = Math.max(now, wallet.shieldUntil ? new Date(wallet.shieldUntil).getTime() : now)
    const until = Math.min(base + hours * 3600 * 1000, now + maxDays * 86400 * 1000)
    const updated = await this.core.db.$transaction(async tx => {
      const w = await this.core.addCoins(tx, userId, -cost, 'shield', null, '购买护盾')
      return tx.petWallet.update({ where: { userId }, data: { shieldUntil: new Date(until) } })
    })
    await this.core.addEvent(userId, 'shield')
    return { coins: updated.coins, shieldUntil: updated.shieldUntil, cost }
  }

  async ledger(auth: Record<string, unknown>, query: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const page = Math.min(100000, Math.max(1, Number(query.page) || 1))
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20))
    const where: Prisma.PetCoinLedgerWhereInput = { userId }
    if (typeof query.type === 'string' && query.type) where.source = query.type
    const [total, rows] = await Promise.all([
      this.core.db.petCoinLedger.count({ where }),
      this.core.db.petCoinLedger.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])
    return {
      list: rows.map(r => ({
        id: r.id,
        delta: r.delta,
        balanceAfter: r.balanceAfter,
        source: r.source,
        remark: r.remark,
        createdAt: r.createdAt,
      })),
      total,
      page,
      pageSize,
    }
  }

  async exchange(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const requestId = String(body.request_id || '').trim()
    const starAmount = Math.floor(Number(body.starAmount || 0))
    if (!Number.isFinite(starAmount) || starAmount <= 0) {
      throw new PetException(PET_CODES.INVALID_PARAM, '请输入正确的星光数量')
    }
    const config = await this.core.getConfig('economy')
    const rate = Number(config.exchangeRate) || 100
    const limit = Number(config.exchangeStarDaily) || 20
    const refId = requestId ? `pet_exchange:${userId}:${requestId.slice(0, 24)}` : null
    if (refId) {
      const dup = await this.core.db.petCoinLedger.findFirst({ where: { userId, refId } })
      if (dup) {
        const wallet = await this.core.getWallet(userId)
        const star = await this.starSummary(userId)
        return {
          refId,
          starAmount,
          coinAmount: dup.delta,
          starBalanceAfter: star.balance,
          coinBalanceAfter: wallet.coins,
          todayStarUsed: star.todayUsed,
          duplicated: true,
        }
      }
    }
    const wallet = await this.core.getWallet(userId)
    const today = dayKey()
    const used = wallet.exchangeDay === today ? wallet.exchangeStar : 0
    if (used + starAmount > limit) {
      throw new PetException(PET_CODES.EXCHANGE_LIMIT, `今日最多兑换 ${limit} 星光`)
    }
    const account = await this.core.db.partyProfile.findUnique({
      where: { clientKey: this.starClientKey(userId) },
      select: { starVal: true },
    })
    if ((account?.starVal || 0) < starAmount) {
      throw new PetException(PET_CODES.STAR_NOT_ENOUGH, '星光不足')
    }
    const coinAmount = starAmount * rate
    const refIdFinal = refId || `pet_exchange:${userId}:${genId().slice(0, 16)}`
    const clientKey = this.starClientKey(userId)
    const updated = await this.core.db.$transaction(async tx => {
      // 星光从 party_profile 扣减：条件更新保证并发下不会透支
      const debited = await tx.partyProfile.updateMany({
        where: { clientKey, starVal: { gte: starAmount } },
        data: { starVal: { decrement: starAmount } },
      })
      if (!debited.count) throw new PetException(PET_CODES.STAR_NOT_ENOUGH, '星光不足')
      const profile = await tx.partyProfile.findUnique({
        where: { clientKey },
        select: { starVal: true },
      })
      await tx.partyStarTrans.create({
        data: {
          id: genId(),
          clientKey,
          amount: -starAmount,
          balanceAfter: profile?.starVal || 0,
          source: 'pet_exchange',
          day: today,
          remark: refIdFinal,
        },
      })
      const w = await this.core.addCoins(tx, userId, coinAmount, 'star_exchange', refIdFinal, '星光兑换')
      await tx.petWallet.update({
        where: { userId },
        data: { exchangeDay: today, exchangeStar: used + starAmount },
      })
      return w
    })
    await this.core.addEvent(userId, 'exchange', `${starAmount} 星光换到 ${coinAmount} 金币`)
    const star = await this.starSummary(userId)
    return {
      refId: refIdFinal,
      starAmount,
      coinAmount,
      starBalanceAfter: star.balance,
      coinBalanceAfter: updated.coins,
      todayStarUsed: star.todayUsed,
    }
  }

  async prizes(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const wallet = await this.core.getWallet(userId)
    const config = await this.core.getConfig('economy')
    const today = dayKey()
    const count = wallet.lotteryDay === today ? wallet.lotteryCount : 0
    const limit = Number(config.lotteryDailyLimit) || LOTTERY_DAILY_LIMIT
    const prizePool = normalizePrizes(config.lotteryPrizes, LOTTERY_PRIZES)
    return {
      prizes: prizePool.map(p => ({
        key: p.key,
        name: p.name,
        type: p.type,
        value: p.value,
        prob: p.prob,
        pityValue: p.pityValue,
      })),
      cost: Number(config.lotteryCost) || LOTTERY_COST,
      remaining: Math.max(0, limit - count),
      pity: wallet.lotteryPity,
      pityLimit: LOTTERY_PITY_LIMIT,
    }
  }

  async draw(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const pet = await this.core.requirePet(userId)
    const requestId = String(body.request_id || '').trim()
    if (requestId) {
      const dup = await this.core.db.petLotteryLog.findFirst({
        where: { id: requestId },
      })
      if (dup) return this.prizes(auth)
    }
    const wallet = await this.core.getWallet(userId)
    const config = await this.core.getConfig('economy')
    const cost = Number(config.lotteryCost) || LOTTERY_COST
    const limit = Number(config.lotteryDailyLimit) || LOTTERY_DAILY_LIMIT
    const today = dayKey()
    const count = wallet.lotteryDay === today ? wallet.lotteryCount : 0
    if (count >= limit) throw new PetException(PET_CODES.DAILY_LIMIT, '今天的抽奖次数用完了')
    if (wallet.coins < cost) throw new PetException(PET_CODES.COIN_NOT_ENOUGH, '金币不够抽奖')
    const prizePool = normalizePrizes(config.lotteryPrizes, LOTTERY_PRIZES)
    const prize = drawPrize(prizePool, wallet.lotteryPity)
    const nextPity = prize.pityValue >= 100 ? 0 : wallet.lotteryPity + 1
    const res = await this.core.db.$transaction(async tx => {
      const w = await this.core.addCoins(tx, userId, -cost, 'lottery', null, '抽奖')
      let petNow = pet
      if (prize.type === 'coin') {
        await this.core.addCoins(
          tx,
          userId,
          prize.value,
          'lottery_prize',
          null,
          `抽奖奖励：${prize.name}`
        )
      } else if (prize.type === 'item') {
        await this.core.grantItem(tx, userId, (prize as { itemKey: string }).itemKey, prize.value)
      } else if (prize.type === 'growth') {
        const grown = await this.core.applyGrowth(tx, pet, prize.value)
        petNow = grown.pet
      }
      await tx.petLotteryLog.create({
        data: {
          id: requestId || genId(),
          userId,
          cost,
          prizeType: prize.type,
          prizeValue: prize.value,
          pityValue: nextPity,
        },
      })
      const walletNow = await tx.petWallet.update({
        where: { userId },
        data: { lotteryDay: today, lotteryCount: count + 1, lotteryPity: nextPity },
      })
      return { wallet: walletNow, pet: petNow }
    })
    await this.core.addEvent(userId, 'lottery', `抽到了${prize.name}`)
    await this.core.checkSkins(userId, res.pet)
    return {
      prize: { key: prize.key, name: prize.name, type: prize.type, value: prize.value },
      wallet: walletView(res.wallet),
      pet: petView(res.pet),
      pity: nextPity,
      coins: res.wallet.coins,
    }
  }

  async airdrop(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const pet = await this.core.requirePet(userId)
    const wallet = await this.core.getWallet(userId)
    const today = dayKey()
    if (wallet.airdropDay === today) {
      throw new PetException(PET_CODES.DAILY_LIMIT, '今天的空投已经领过了')
    }
    const config = await this.core.getConfig('economy')
    const mode = config.airdropMode === AIRDROP_MODE_FIXED ? AIRDROP_MODE_FIXED : 'pool'
    const itemConfigs = mode === AIRDROP_MODE_FIXED ? await this.core.listItems(true) : []
    const res = await this.core.db.$transaction(async tx => {
      let prize: Prize
      if (mode === AIRDROP_MODE_FIXED) {
        const fixed = fixedAirdropPrize(config, itemConfigs)
        if (!fixed) throw new PetException(PET_CODES.INVALID_PARAM, '空投奖励配置异常')
        prize = fixed
      } else {
        // 锁定经济配置行，串行化当日空投库存判定，避免并发超发
        await tx.$queryRaw`SELECT \`key\` FROM pet_config WHERE \`key\` = 'economy' FOR UPDATE`
        const logs = await tx.petAirdropLog.findMany({
          where: { airdropDay: today },
          select: { prizeJson: true },
        })
        const pool = normalizePrizes(config.airdropPrizes, AIRDROP_PRIZES)
        const available = availableAirdropPrizes(pool, countUsedPrizeKeys(logs))
        if (!available.length) {
          throw new PetException(PET_CODES.DAILY_LIMIT, '今日空投已发完，明天再来吧')
        }
        prize = pickWeighted(available)
      }
      let petNow = pet
      if (prize.type === 'coin') {
        await this.core.addCoins(tx, userId, prize.value, 'airdrop', null, `空投：${prize.name}`)
      } else if (prize.type === 'item' || prize.type === 'voucher') {
        await this.core.grantItem(
          tx,
          userId,
          prize.itemKey || VOUCHER_ITEM_KEY,
          prize.value
        )
      } else {
        const grown = await this.core.applyGrowth(tx, pet, prize.value)
        petNow = grown.pet
      }
      await tx.petAirdropLog.create({
        data: {
          id: genId(),
          userId,
          airdropDay: today,
          prizeJson: prize as unknown as Prisma.InputJsonValue,
        },
      })
      const walletNow = await tx.petWallet.update({
        where: { userId },
        data: { airdropDay: today },
      })
      return { wallet: walletNow, pet: petNow, prize }
    })
    const prize = res.prize
    await this.core.addEvent(userId, 'airdrop', `捡到${prize.name}`)
    await this.core.checkSkins(userId, res.pet)
    return {
      prize: { key: prize.key, name: prize.name, type: prize.type, value: prize.value },
      wallet: walletView(res.wallet),
      pet: petView(res.pet),
      coins: res.wallet.coins,
    }
  }
}
