/**
 * 宠友：列表 / 详情 / 互喂 / 解除结伴
 */
import { Injectable } from '@nestjs/common'
import { PetCoreService } from './pet.core.service'
import { PetException } from './pet.exception'
import { PET_CODES, FRIEND_LIMIT } from './pet.constants'
import { dayKey, genId, walletView } from './pet.util'
import { pushUser } from './pet.ws'

@Injectable()
export class PetFriendService {
  constructor(private readonly core: PetCoreService) {}

  private async assertSocial() {
    const config = await this.core.getConfig('switch')
    if (config.socialEnabled === false) throw new PetException(PET_CODES.MODULE_OFF, '社交功能暂未开放')
  }

  private pair(a: bigint, b: bigint): { userAId: bigint; userBId: bigint } {
    return a < b ? { userAId: a, userBId: b } : { userAId: b, userBId: a }
  }

  private async getBond(userId: bigint, otherId: bigint) {
    const { userAId, userBId } = this.pair(userId, otherId)
    return this.core.db.petFriend.findUnique({ where: { userAId_userBId: { userAId, userBId } } })
  }

  /** 读取时断签：最后互相投喂早于昨天 → 连续天数清零 */
  private async normalizeBond(bond: Awaited<ReturnType<PetFriendService['getBond']>>) {
    if (!bond) return bond
    if (bond.status !== 'streak') return bond
    const yesterday = dayKey(-1)
    if (bond.lastMutualDay && bond.lastMutualDay >= yesterday) return bond
    return this.core.db.petFriend.update({
      where: { id: bond.id },
      data: { streakDays: 0, buffDay: null },
    })
  }

  async list(auth: Record<string, unknown>, query: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const page = Math.min(100000, Math.max(1, Number(query.page) || 1))
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20))
    const keyword = String(query.keyword || '').trim()
    const where: Record<string, unknown> = { userId: { not: userId } }
    if (keyword) {
      const users = await this.core.db.user.findMany({
        where: { name: { contains: keyword } },
        select: { id: true },
        take: 100,
      })
      const ids = users.map(u => u.id)
      where.OR = [
        { name: { contains: keyword } },
        ...(ids.length ? [{ userId: { in: ids } }] : []),
      ]
    }
    const [total, pets] = await Promise.all([
      this.core.db.pet.count({ where }),
      this.core.db.pet.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])
    const ids = pets.map(p => p.userId)
    const today = dayKey()
    const [names, fedRows, bonds] = await Promise.all([
      this.core.getUserNames(ids),
      this.core.db.petFriendFeed.findMany({
        where: { fromUserId: userId, toUserId: { in: ids }, feedDay: today },
        select: { toUserId: true },
      }),
      this.core.db.petFriend.findMany({
        where: {
          status: { in: ['streak', 'bonded'] },
          OR: [{ userAId: userId, userBId: { in: ids } }, { userBId: userId, userAId: { in: ids } }],
        },
      }),
    ])
    const fedSet = new Set(fedRows.map(r => String(r.toUserId)))
    const bondMap: Record<string, (typeof bonds)[number]> = {}
    for (const b of bonds) {
      const other = b.userAId === userId ? b.userBId : b.userAId
      bondMap[String(other)] = b
    }
    return {
      list: pets.map(p => {
        const bond = bondMap[String(p.userId)]
        return {
          userId: String(p.userId),
          name: names[String(p.userId)] || '星旅人',
          petName: p.name,
          species: p.species,
          skinKey: p.skinKey,
          level: p.level,
          intimacy: p.intimacy,
          streakDays: bond ? bond.streakDays : 0,
          bondStatus: bond ? bond.status : '',
          todayFed: fedSet.has(String(p.userId)),
        }
      }),
      total,
      page,
      pageSize,
    }
  }

  async detail(auth: Record<string, unknown>, otherRaw: string) {
    const userId = this.core.uidOf(auth)
    const otherId = this.parseUid(otherRaw)
    if (otherId === userId) throw new PetException(PET_CODES.INVALID_PARAM, '不能和自己互动')
    const pet = await this.core.getPet(otherId)
    if (!pet) throw new PetException(PET_CODES.INVALID_PARAM, '对方还没有领养宠物')
    const name = await this.core.getUserName(otherId)
    const today = dayKey()
    const bond = await this.normalizeBond(await this.getBond(userId, otherId))
    const [fed, visited, pranked] = await Promise.all([
      this.core.db.petFriendFeed.count({
        where: { fromUserId: userId, toUserId: otherId, feedDay: today },
      }),
      this.core.db.petVisit.count({
        where: { hostUserId: otherId, visitorUserId: userId, action: 'visit', visitDay: today },
      }),
      this.core.db.petVisit.count({
        where: { hostUserId: otherId, visitorUserId: userId, action: 'prank', visitDay: today },
      }),
    ])
    const wallet = await this.core.getWallet(userId)
    return {
      friend: {
        userId: String(otherId),
        name,
        petName: pet.name,
        species: pet.species,
        skinKey: pet.skinKey,
        level: pet.level,
        intimacy: pet.intimacy,
        privacyVisit: pet.privacyVisit,
        streakDays: bond ? bond.streakDays : 0,
        bondStatus: bond ? bond.status : '',
        buffActive: bond ? bond.buffDay === today : false,
      },
      today: {
        fed: fed > 0,
        visited: visited > 0,
        pranked: pranked > 0,
        canFeed: fed === 0 && wallet.coins >= 10,
      },
    }
  }

  async feed(auth: Record<string, unknown>, otherRaw: string, body: Record<string, unknown>) {
    await this.assertSocial()
    const userId = this.core.uidOf(auth)
    const otherId = this.parseUid(otherRaw)
    if (otherId === userId) throw new PetException(PET_CODES.INVALID_PARAM, '不能投喂自己')
    const targetPet = await this.core.getPet(otherId)
    if (!targetPet) throw new PetException(PET_CODES.INVALID_PARAM, '对方还没有领养宠物')
    const requestId = String(body.request_id || '').trim()
    const today = dayKey()
    if (requestId) {
      const dup = await this.core.db.petCoinLedger.findFirst({
        where: { userId, refId: requestId },
      })
      if (dup) return this.detail(auth, otherRaw)
    }
    const dailyCount = await this.core.db.petFriendFeed.count({
      where: { fromUserId: userId, feedDay: today },
    })
    if (dailyCount >= 3) {
      throw new PetException(PET_CODES.DAILY_LIMIT, '今天已经投喂 3 位宠友啦')
    }
    const already = await this.core.db.petFriendFeed.findUnique({
      where: {
        fromUserId_toUserId_feedDay: { fromUserId: userId, toUserId: otherId, feedDay: today },
      },
    })
    if (already) throw new PetException(PET_CODES.DAILY_LIMIT, '今天已经喂过这位宠友了')
    const wallet = await this.core.getWallet(userId)
    if (wallet.coins < 10) throw new PetException(PET_CODES.COIN_NOT_ENOUGH, '金币不够，先攒一点吧')

    const bondInfo = await this.core.db.$transaction(async tx => {
      await this.core.addCoins(tx, userId, -10, 'friend_feed', requestId || null, '宠友互喂')
      await tx.petFriendFeed.create({
        data: { id: requestId || genId(), fromUserId: userId, toUserId: otherId, feedDay: today },
      })
      await this.core.applyGrowth(tx, targetPet, 5)
      return this.upsertBond(tx, userId, otherId, today)
    })

    await this.core.addEvent(userId, 'friend_feed', `给 ${targetPet.name} 送去一口投喂`)
    await this.core.addEvent(otherId, 'friend_feed', '收到了远方寄来的一口投喂')
    const myName = await this.core.getUserName(userId)
    await this.core.addNotification(otherId, 'friend_feed', `${myName} 来投喂了`, '你的宠物收了 5 成长', {
      fromUserId: String(userId),
    })
    await this.core.checkSkins(userId)
    await this.core.checkSkins(otherId, targetPet)
    pushUser(otherId, 'pet.feed', { fromUserId: String(userId), growth: 5 })
    if (bondInfo && bondInfo.streakDays > 0) {
      pushUser(otherId, 'pet.friend_buff', { streakDays: bondInfo.streakDays })
      if (bondInfo.justBonded) {
        pushUser(userId, 'pet.friend_bonded', { userId: String(otherId), streakDays: bondInfo.streakDays })
        pushUser(otherId, 'pet.friend_bonded', { userId: String(userId), streakDays: bondInfo.streakDays })
      }
    }
    const detail = await this.detail(auth, otherRaw)
    return {
      friend: detail.friend,
      wallet: walletView(await this.core.getWallet(userId)),
      bond: bondInfo ? { streakDays: bondInfo.streakDays, status: bondInfo.status } : null,
      reward: { growth: 5, coins: -10 },
    }
  }

  private async upsertBond(
    tx: Record<string, any>,
    userId: bigint,
    otherId: bigint,
    today: string
  ): Promise<{ streakDays: number; status: string; justBonded: boolean } | null> {
    // 双向当日记录齐全才算互相投喂
    const [mine, theirs] = await Promise.all([
      tx.petFriendFeed.findUnique({
        where: { fromUserId_toUserId_feedDay: { fromUserId: userId, toUserId: otherId, feedDay: today } },
      }),
      tx.petFriendFeed.findUnique({
        where: { fromUserId_toUserId_feedDay: { fromUserId: otherId, toUserId: userId, feedDay: today } },
      }),
    ])
    if (!mine || !theirs) return null
    const { userAId, userBId } = this.pair(userId, otherId)
    let bond = await tx.petFriend.findUnique({ where: { userAId_userBId: { userAId, userBId } } })
    if (!bond) {
      const active = await tx.petFriend.count({
        where: {
          status: { in: ['streak', 'bonded'] },
          OR: [{ userAId: userId }, { userBId: userId }],
        },
      })
      if (active >= FRIEND_LIMIT) return null
      bond = await tx.petFriend.create({
        data: {
          id: genId(),
          userAId,
          userBId,
          status: 'streak',
          streakDays: 1,
          lastMutualDay: today,
          buffDay: today,
        },
      })
      return { streakDays: bond.streakDays, status: bond.status, justBonded: false }
    }
    if (bond.status === 'released') {
      bond = await tx.petFriend.update({
        where: { id: bond.id },
        data: {
          status: 'streak',
          streakDays: 1,
          lastMutualDay: today,
          buffDay: today,
          releasedAt: null,
          bondedAt: null,
        },
      })
      return { streakDays: bond.streakDays, status: bond.status, justBonded: false }
    }
    if (bond.lastMutualDay === today) {
      await tx.petFriend.update({ where: { id: bond.id }, data: { buffDay: today } })
      return { streakDays: bond.streakDays, status: bond.status, justBonded: false }
    }
    const streakDays = bond.streakDays + 1
    const justBonded = streakDays >= 10 && bond.status !== 'bonded'
    bond = await tx.petFriend.update({
      where: { id: bond.id },
      data: {
        streakDays,
        lastMutualDay: today,
        buffDay: today,
        status: justBonded ? 'bonded' : bond.status,
        bondedAt: justBonded ? new Date() : bond.bondedAt,
      },
    })
    if (justBonded) {
      await this.core.addEvent(userId, 'friend_bonded', '陪伴满十天，正式结伴')
      await this.core.addEvent(otherId, 'friend_bonded', '陪伴满十天，正式结伴')
      await this.core.addNotification(userId, 'friend_bonded', '你们正式结伴啦', '连续 10 天互相投喂，成为了结伴宠友', {
        userId: String(otherId),
      })
      await this.core.addNotification(otherId, 'friend_bonded', '你们正式结伴啦', '连续 10 天互相投喂，成为了结伴宠友', {
        userId: String(userId),
      })
    }
    return { streakDays: bond.streakDays, status: bond.status, justBonded }
  }

  async release(auth: Record<string, unknown>, otherRaw: string) {
    await this.assertSocial()
    const userId = this.core.uidOf(auth)
    const otherId = this.parseUid(otherRaw)
    const bond = await this.getBond(userId, otherId)
    if (!bond || bond.status === 'released') {
      throw new PetException(PET_CODES.INVALID_PARAM, '你们还没有结伴')
    }
    await this.core.db.petFriend.update({
      where: { id: bond.id },
      data: { status: 'released', streakDays: 0, buffDay: null, releasedAt: new Date() },
    })
    await this.core.addEvent(userId, 'friend_release', '这段结伴停在今天')
    await this.core.addEvent(otherId, 'friend_release', '这段结伴停在今天')
    const myName = await this.core.getUserName(userId)
    await this.core.addNotification(otherId, 'friend_release', '结伴已解除', `${myName} 解除了你们的结伴关系`, {
      userId: String(userId),
    })
    pushUser(otherId, 'pet.friend_release', { userId: String(userId) })
    return { released: true }
  }

  private parseUid(raw: string): bigint {
    const s = String(raw || '')
    if (!/^\d+$/.test(s)) throw new PetException(PET_CODES.INVALID_PARAM, '用户不存在')
    return BigInt(s)
  }
}
