/**
 * 宠物域定时任务：
 * - 每 5 分钟：出游结束满 7 天自动入账；超时未开始的匹配对局自动取消
 * - 每日 00:05：写入前一日 pet_daily_stat
 */
import { Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { PetCoreService } from './pet.core.service'
import { PetTravelService } from './pet.travel.service'
import { dayKey, todayDateOnly } from './pet.util'

@Injectable()
export class PetSchedulerService {
  private readonly logger = new Logger(PetSchedulerService.name)

  constructor(
    private readonly core: PetCoreService,
    private readonly travel: PetTravelService
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async autoClaimTravels() {
    const deadline = new Date(Date.now() - 7 * 86400 * 1000)
    const rows = await this.core.db.petTravel.findMany({
      where: { status: { in: ['traveling', 'finished'] }, endsAt: { lte: deadline } },
      take: 100,
    })
    for (const row of rows) {
      try {
        await this.travel.claimById(row.id, null, 'auto')
      } catch (err) {
        this.logger.warn(`auto claim travel ${row.id} failed: ${(err as Error).message}`)
      }
    }
    // 等待超过 2 小时的匹配自动取消
    const staleWaiting = await this.core.db.petGomokuMatch.findMany({
      where: { status: 'waiting', createdAt: { lte: new Date(Date.now() - 2 * 3600 * 1000) } },
      take: 100,
    })
    if (staleWaiting.length) {
      await this.core.db.petGomokuMatch.updateMany({
        where: { id: { in: staleWaiting.map(m => m.id) } },
        data: { status: 'cancelled', finishReason: 'expired', endedAt: new Date() },
      })
    }
  }

  @Cron('5 0 * * *')
  async buildDailyStats() {
    const date = todayDateOnly(new Date(Date.now() - 86400 * 1000))
    const next = new Date(date.getTime() + 86400000)
    const interactionTypes = ['feed', 'stroke', 'travel_start', 'collect', 'friend_feed', 'gomoku_win', 'gomoku_lose', 'gomoku_draw']
    const [events, newAdoptions, ledger, gomokuMatches] = await Promise.all([
      this.core.db.petEventLog.findMany({
        where: { createdAt: { gte: date, lt: next }, type: { in: interactionTypes } },
        select: { userId: true },
      }),
      this.core.db.pet.count({ where: { adoptAt: { gte: date, lt: next } } }),
      this.core.db.petCoinLedger.findMany({
        where: { createdAt: { gte: date, lt: next } },
        select: { delta: true, source: true },
      }),
      this.core.db.petGomokuMatch.count({ where: { status: 'finished', endedAt: { gte: date, lt: next } } }),
    ])
    const petUsers = new Set(events.map(event => String(event.userId))).size
    const interactions = events.length
    let coinProduce = 0
    let coinConsume = 0
    let coinFromStar = 0
    let starExchange = 0
    for (const row of ledger) {
      if (row.delta > 0) coinProduce += row.delta
      if (row.delta < 0) coinConsume += -row.delta
      if (row.source === 'star_exchange') {
        starExchange += 1
        coinFromStar += row.delta
      }
    }
    await this.core.db.petDailyStat.upsert({
      where: { date },
      create: {
        date,
        petUsers,
        newAdoptions,
        interactions,
        coinProduce,
        coinConsume,
        gomokuMatches,
        starExchange,
        coinFromStar,
      },
      update: {
        petUsers,
        newAdoptions,
        interactions,
        coinProduce,
        coinConsume,
        gomokuMatches,
        starExchange,
        coinFromStar,
      },
    })
    this.logger.log(`pet daily stat written for ${dayKey(0, date)}`)
  }
}
