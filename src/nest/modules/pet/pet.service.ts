/**
 * 宠物档案 / 抚摸 / 投喂 业务（端点见 pet.controller.ts）
 */
import { Injectable } from '@nestjs/common'
import { PetCoreService } from './pet.core.service'
import { PetException } from './pet.exception'
import { PET_CODES, PET_ITEMS, STROKE_GROWTH, STROKE_INTIMACY, findItem, staminaCapOf } from './pet.constants'
import { dayKey, genId, petView, walletView } from './pet.util'
import { pushUser } from './pet.ws'

const NAME_RE = /^[\u4e00-\u9fa5a-zA-Z0-9_·]{1,12}$/

@Injectable()
export class PetService {
  constructor(private readonly core: PetCoreService) {}

  private assertName(raw: unknown): string {
    const name = String(raw || '').trim()
    if (!NAME_RE.test(name)) {
      throw new PetException(PET_CODES.INVALID_PARAM, '名字需为 1-12 个中文、字母或数字')
    }
    return name
  }

  async adopt(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const exist = await this.core.getPet(userId)
    if (exist) return this.core.meSnapshot(userId)
    const species = body.species === 'dog' ? 'dog' : 'cat'
    const name = this.assertName(body.name)
    const today = dayKey()
    const now = new Date()
    const skinKey = species === 'dog' ? 'dog_origin' : 'cat_origin'
    await this.core.db.$transaction(async tx => {
      await tx.pet.create({
        data: {
          id: genId(),
          userId,
          species,
          name,
          skinKey,
          level: 1,
          growth: 0,
          stamina: 100,
          staminaUpdatedAt: now,
          staminaDecayAt: now,
          adoptAt: now,
          lastStrokeDay: null,
          privacyVisit: true,
        },
      })
      // 补给站等入口会提前创建钱包，此处必须 upsert，直接 create 会撞主键导致领养事务整体回滚
      await tx.petWallet.upsert({
        where: { userId },
        create: { userId, coins: 0, lastCollectAt: now },
        update: {},
      })
      for (const item of PET_ITEMS.slice(0, 2)) {
        await tx.petInventory.upsert({
          where: { userId_itemKey: { userId, itemKey: item.itemKey } },
          create: { id: genId(), userId, itemKey: item.itemKey, qty: item.itemKey === 'cat_food' ? 3 : 1 },
          update: {},
        })
      }
      await tx.petSkinUnlock.upsert({
        where: { userId_skinKey: { userId, skinKey } },
        create: { id: genId(), userId, skinKey },
        update: {},
      })
      await this.core.addCoins(tx, userId, 100, 'adopt', null, '领养礼金')
      await tx.petEventLog.create({
        data: {
          id: genId(),
          userId,
          type: 'adopt',
          title: `${name} 跟你回家了`,
          payloadJson: { species, skinKey },
        },
      })
    })
    await this.core.checkSkins(userId)
    pushUser(userId, 'pet.adopt', { name })
    return this.core.meSnapshot(userId)
  }

  async me(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    return this.core.meSnapshot(userId)
  }

  async rename(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const pet = await this.core.requirePet(userId)
    const today = dayKey()
    if (pet.renameDay === today) {
      throw new PetException(PET_CODES.DAILY_LIMIT, '今天已经改过名字了，明天再来')
    }
    const name = this.assertName(body.name)
    const updated = await this.core.db.pet.update({
      where: { id: pet.id },
      data: { name, renameDay: today },
    })
    await this.core.addEvent(userId, 'rename', `新名字：${name}`)
    return { pet: petView(updated), wallet: walletView(await this.core.getWallet(userId)) }
  }

  async stroke(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const pet = await this.core.requireIdlePet(userId)
    const today = dayKey()
    if (pet.lastStrokeDay === today) {
      return {
        firstToday: false,
        pet: petView(pet),
        reward: { growth: 0, intimacy: 0 },
      }
    }
    const res = await this.core.db.$transaction(async tx => {
      const grown = await this.core.applyGrowth(tx, pet, STROKE_GROWTH)
      const updated = await tx.pet.update({
        where: { id: pet.id },
        data: {
          lastStrokeDay: today,
          intimacy: { increment: STROKE_INTIMACY },
        },
      })
      return { pet: updated, levelUp: grown.levelUp }
    })
    await this.core.addEvent(userId, 'stroke')
    await this.core.checkSkins(userId, res.pet)
    if (res.levelUp) pushUser(userId, 'pet.level_up', { level: res.pet.level, name: res.pet.name })
    return {
      firstToday: true,
      pet: petView(res.pet),
      reward: { growth: STROKE_GROWTH, intimacy: STROKE_INTIMACY },
      levelUp: res.levelUp,
    }
  }

  async feed(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    // 出游途中也允许投喂，仅做体力与出游到期惰性结算
    const pet = await this.core.settleTravel(
      await this.core.settleStamina(await this.core.requirePet(userId))
    )
    const itemKey = String(body.itemKey || '')
    const item = findItem(itemKey)
    if (!item) throw new PetException(PET_CODES.INVALID_PARAM, '没有这种食物')
    const today = dayKey()
    const config = await this.core.getConfig('economy')
    const base = await this.core.getConfig('base')
    const limit = Number(base.feedDailyLimit) || 6
    const feedToday = await this.core.db.petFeedLog.count({
      where: { ownerUserId: userId, feedDay: today },
    })
    if (feedToday >= limit) {
      throw new PetException(PET_CODES.DAILY_LIMIT, `今天已经投喂 ${limit} 次啦`)
    }
    const price = Number((config.feedPrices as Record<string, number>)?.[itemKey]) || item.price
    const result = await this.core.db.$transaction(async tx => {
      let coinCost = 0
      const usedItem = await this.core.consumeItem(tx, userId, itemKey, 1)
      if (!usedItem) {
        await this.core.addCoins(tx, userId, -price, 'feed', null, `购买${item.name}`)
        coinCost = price
      }
      const grown = await this.core.applyGrowth(tx, pet, item.growth)
      const cap = staminaCapOf(pet.level)
      const stamina = Math.min(cap, pet.stamina + item.stamina)
      let updated = await tx.pet.update({
        where: { id: pet.id },
        data: {
          stamina,
          staminaUpdatedAt: new Date(),
          intimacy: { increment: item.intimacy },
          lastFeedAt: new Date(),
        },
      })
      if (itemKey === 'fish') {
        await tx.petWallet.update({ where: { userId }, data: { fishBuffDay: today } })
      }
      await tx.petFeedLog.create({
        data: {
          id: genId(),
          petId: pet.id,
          ownerUserId: userId,
          actorUserId: userId,
          itemKey,
          coinCost,
          growthDelta: item.growth,
          staminaDelta: item.stamina,
          intimacyDelta: item.intimacy,
          feedDay: today,
        },
      })
      const wallet = await this.core.getWallet(userId)
      return {
        pet: grown.pet,
        wallet,
        levelUp: grown.levelUp,
        coinCost,
        inventory: await tx.petInventory.findMany({ where: { userId } }),
      }
    })
    await this.core.addEvent(userId, 'feed', `${pet.name} 吃掉了${item.name}`, { itemKey })
    await this.core.checkSkins(userId, result.pet)
    if (result.levelUp) pushUser(userId, 'pet.level_up', { level: result.pet.level, name: result.pet.name })
    return {
      pet: petView(result.pet),
      wallet: walletView(result.wallet),
      feedToday: feedToday + 1,
      feedLimit: limit,
      reward: {
        growth: item.growth,
        stamina: item.stamina,
        intimacy: item.intimacy,
        coinCost: result.coinCost,
      },
      levelUp: result.levelUp,
    }
  }

  async items(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const inventory = await this.core.getInventory(userId)
    return {
      items: PET_ITEMS.map(i => ({
        ...i,
        qty: (inventory.find(x => x.itemKey === i.itemKey) || { qty: 0 }).qty,
      })),
      skinFragment: 0,
    }
  }

  async buff(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const bonds = await this.core.bondList(userId)
    return { bonds, limit: 3 }
  }
}
