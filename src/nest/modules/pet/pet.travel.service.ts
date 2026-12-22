/**
 * 出游：派出 / 查询 / 领取（含 7 天自动入账）
 */
import { Injectable } from '@nestjs/common'
import type { PetTravel, Prisma } from '@prisma/client'
import { PetCoreService } from './pet.core.service'
import { PetException } from './pet.exception'
import type { PetItem } from './pet.constants'
import {
  PET_CODES,
  TRAVEL_DESTINATIONS,
  TRAVEL_DURATIONS,
  TRAVEL_POSTCARDS,
  findDestination,
  findTravelDuration,
  staminaCapOf,
} from './pet.constants'
import { dayKey, genId, petView, randomInt, walletView } from './pet.util'
import { pushUser } from './pet.ws'

type Reward = {
  coins: number
  items: Array<{ itemKey: string; qty: number }>
  growth: number
  postcard: string
  fishBuff: boolean
}

type DestinationOption = { key: string; name: string; emoji: string; desc?: string }
type DurationOption = {
  key: string
  name: string
  minutes: number
  stamina: number
  coinBase: number
  growth: number
  itemProb: number
}
type TravelOptions = { destinations: DestinationOption[]; durations: DurationOption[] }

@Injectable()
export class PetTravelService {
  constructor(private readonly core: PetCoreService) {}

  private async options(): Promise<TravelOptions> {
    const config = await this.core.getConfig('travel')
    const destinations = Array.isArray(config.destinations) && config.destinations.length
      ? (config.destinations as DestinationOption[])
      : [...TRAVEL_DESTINATIONS]
    const rawDurations = Array.isArray(config.durations) && config.durations.length
      ? (config.durations as Array<Partial<DurationOption>>)
      : [...TRAVEL_DURATIONS]
    const durations = rawDurations.map((item) => {
      const fallback = findTravelDuration(String(item.key || ''))
      const growth = Number(item.growth)
      return {
        ...fallback,
        ...item,
        growth: Number.isFinite(growth) && growth >= 0 ? growth : fallback?.growth || 3,
      } as DurationOption
    })
    return { destinations, durations }
  }

  private buildReward(
    duration: DurationOption,
    destinationKey: string,
    fishBuff: boolean,
    itemConfigs: PetItem[]
  ): Reward {
    const ratio = 0.8 + Math.random() * 0.4
    const buff = fishBuff ? 1.05 : 1
    const coins = Math.round(duration.coinBase * ratio * buff)
    const items: Array<{ itemKey: string; qty: number }> = []
    if (Math.random() < duration.itemProb) {
      const pool = itemConfigs.length ? itemConfigs.map(item => item.itemKey) : ['cat_food', 'can', 'fish']
      const itemKey = pool[randomInt(0, pool.length - 1)]
      items.push({ itemKey, qty: itemKey === 'fish' ? 1 : randomInt(1, 2) })
    }
    const growth = Number(duration.growth) || 3
    const postcard = TRAVEL_POSTCARDS[Math.abs(hash(destinationKey + duration.key)) % TRAVEL_POSTCARDS.length]
    return { coins, items, growth, postcard, fishBuff }
  }

  async create(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const config = await this.core.getConfig('switch')
    if (config.travelEnabled === false) {
      throw new PetException(PET_CODES.MODULE_OFF, '出游功能暂未开放')
    }
    const pet = await this.core.requireIdlePet(userId)
    if (pet.status === 'returned') {
      throw new PetException(PET_CODES.TRAVEL_UNCLAIMED, '上次的旅行包裹还没领取，先收下再出发')
    }
    const destinationKey = String(body.destinationKey || '')
    const durationKey = String(body.durationKey || '')
    const options = await this.options()
    const destination = options.destinations.find(d => d.key === destinationKey) || options.destinations[0]
    const duration = options.durations.find(d => d.key === durationKey) || options.durations[0]
    if (pet.stamina < duration.stamina) {
      throw new PetException(PET_CODES.STAMINA_NOT_ENOUGH, '体力不足，先休息一下')
    }
    const wallet = await this.core.getWallet(userId)
    const today = dayKey()
    const fishBuff = wallet.fishBuffDay === today
    const itemConfigs = await this.core.listItems()
    const reward = this.buildReward(duration, destination.key, fishBuff, itemConfigs)
    const now = new Date()
    const endsAt = new Date(now.getTime() + duration.minutes * 60 * 1000)
    const travel = await this.core.db.$transaction(async tx => {
      await this.core.spendStamina(tx, pet, duration.stamina)
      const row = await tx.petTravel.create({
        data: {
          id: genId(),
          petId: pet.id,
          userId,
          destinationKey: destination.key,
          durationKey: duration.key,
          startedAt: now,
          endsAt,
          status: 'traveling',
          rewardJson: reward as unknown as Prisma.InputJsonValue,
          postcardKey: destination.key,
        },
      })
      await tx.pet.update({ where: { id: pet.id }, data: { status: 'traveling' } })
      await this.core.addEvent(userId, 'travel_start', `出发去${destination.name}`, {
        travelId: row.id,
      })
      return row
    })
    return {
      travel: this.view(travel, options),
      pet: petView(await this.core.requirePet(userId)),
      staminaCap: staminaCapOf(pet.level),
    }
  }

  async list(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    // 先惰性结算到期的出游（petTravel → finished、pet → returned），保证状态即时归位
    await this.core.settleTravel(await this.core.requirePet(userId))
    const now = Date.now()
    const rows = await this.core.db.petTravel.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    })
    const synced: PetTravel[] = []
    for (const row of rows) {
      if (row.status === 'traveling' && new Date(row.endsAt).getTime() <= now) {
        synced.push(
          await this.core.db.petTravel.update({ where: { id: row.id }, data: { status: 'finished' } })
        )
      } else {
        synced.push(row)
      }
    }
    const currentRow = synced.find(r => r.status === 'traveling' || r.status === 'finished')
    const options = await this.options()
    const current = currentRow ? this.view(currentRow, options) : null
    const pet = await this.core.requirePet(userId)
    return {
      current,
      list: synced.map(r => this.view(r, options)),
      staminaCap: staminaCapOf(pet.level),
    }
  }

  async claim(auth: Record<string, unknown>, travelId: string) {
    const userId = this.core.uidOf(auth)
    return this.claimById(travelId, userId, 'manual')
  }

  async claimById(travelId: string, userId: bigint | null, claimType: 'manual' | 'auto') {
    const options = await this.options()
    const travel = await this.core.db.petTravel.findUnique({ where: { id: travelId } })
    if (!travel) throw new PetException(PET_CODES.INVALID_PARAM, '出游记录不存在')
    if (userId !== null && travel.userId !== userId) {
      throw new PetException(PET_CODES.NOT_OWNER, '这不是你的出游记录')
    }
    const pet = await this.core.requirePet(travel.userId)
    if (travel.status === 'claimed') {
      return {
        travel: this.view(travel, options),
        wallet: walletView(await this.core.getWallet(travel.userId)),
        pet: petView(pet),
        reward: travel.rewardJson || {},
        alreadyClaimed: true,
      }
    }
    if (new Date(travel.endsAt).getTime() > Date.now()) {
      throw new PetException(PET_CODES.TRAVELING, '还在路上，再等等')
    }
    const reward = (travel.rewardJson || {}) as unknown as Reward
    const res = await this.core.db.$transaction(async tx => {
      const updated = await tx.petTravel.update({
        where: { id: travel.id },
        data: { status: 'claimed', claimedAt: new Date(), claimType },
      })
      const wallet = await this.core.addCoins(
        tx,
        travel.userId,
        Number(reward.coins) || 0,
        'travel_reward',
        travel.id,
        '出游奖励'
      )
      for (const item of reward.items || []) {
        await this.core.grantItem(tx, travel.userId, item.itemKey, item.qty)
      }
      const grown = await this.core.applyGrowth(tx, pet, Number(reward.growth) || 0)
      const updatedPet = await tx.pet.update({
        where: { id: pet.id },
        data: { status: 'idle' },
      })
      await this.core.addEvent(
        travel.userId,
        claimType === 'auto' ? 'travel_auto' : 'travel_return',
        claimType === 'auto' ? '旅行太久，奖励被代为收好' : '旅行回来了，带了一身风'
      )
      return { travel: updated, wallet, pet: grown.pet || updatedPet, levelUp: grown.levelUp }
    })
    await this.core.checkSkins(travel.userId, res.pet)
    pushUser(travel.userId, 'pet.travel_return', {
      travelId: travel.id,
      coins: reward.coins,
      growth: reward.growth,
    })
    return {
      travel: this.view(res.travel, options),
      wallet: walletView(res.wallet),
      pet: petView(res.pet),
      reward,
      alreadyClaimed: false,
    }
  }

  private view(row: PetTravel, options?: TravelOptions) {
    const dest = options?.destinations.find(d => d.key === row.destinationKey) || findDestination(row.destinationKey)
    const dur = options?.durations.find(d => d.key === row.durationKey) || findTravelDuration(row.durationKey)
    return {
      id: row.id,
      destinationKey: row.destinationKey,
      destinationName: dest ? dest.name : row.destinationKey,
      emoji: dest ? dest.emoji : '🌙',
      durationKey: row.durationKey,
      durationName: dur ? dur.name : row.durationKey,
      startedAt: row.startedAt,
      endsAt: row.endsAt,
      status: row.status,
      reward: row.status === 'traveling' ? null : row.rewardJson || null,
      postcardKey: row.postcardKey,
      claimedAt: row.claimedAt,
    }
  }
}

function hash(str: string): number {
  let h = 0
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0
  return h
}
