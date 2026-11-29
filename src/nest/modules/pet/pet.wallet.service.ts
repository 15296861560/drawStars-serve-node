/**
 * 金币钱包 / 定时金币 / 护盾 / 星光兑换 / 抽奖 / 空投 / 金币账本
 */
import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PetCoreService } from './pet.core.service'
import { PetException } from './pet.exception'
import {
  AIRDROP_PRIZES,
  COIN_PENDING_CAP,
  LOTTERY_COST,
  LOTTERY_DAILY_LIMIT,
  LOTTERY_PITY_LIMIT,
  LOTTERY_PRIZES,
  PET_CODES,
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
    }))
    .filter(p => p.key && p.name && p.prob > 0)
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
    const prize = pickWeighted(normalizePrizes(config.airdropPrizes, AIRDROP_PRIZES))
    const res = await this.core.db.$transaction(async tx => {
      let petNow = pet
      if (prize.type === 'coin') {
        await this.core.addCoins(tx, userId, prize.value, 'airdrop', null, `空投：${prize.name}`)
      } else if (prize.type === 'item') {
        await this.core.grantItem(tx, userId, (prize as { itemKey: string }).itemKey, prize.value)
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
      return { wallet: walletNow, pet: petNow }
    })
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
