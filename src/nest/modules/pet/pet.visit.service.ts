/**
 * 串门 / 搞破坏 / 收拾 / 隐私开关
 */
import { Injectable } from '@nestjs/common'
import { PetCoreService } from './pet.core.service'
import { PetException } from './pet.exception'
import { PET_CODES, PRANK_OUTCOMES } from './pet.constants'
import { dayKey, genId, petView, pickWeighted, walletView } from './pet.util'
import { pushUser } from './pet.ws'

@Injectable()
export class PetVisitService {
  constructor(private readonly core: PetCoreService) {}

  private async assertSocial() {
    const config = await this.core.getConfig('switch')
    if (config.socialEnabled === false) throw new PetException(PET_CODES.MODULE_OFF, '社交功能暂未开放')
  }

  private parseUid(raw: string): bigint {
    const s = String(raw || '')
    if (!/^\d+$/.test(s)) throw new PetException(PET_CODES.INVALID_PARAM, '用户不存在')
    return BigInt(s)
  }

  async list(auth: Record<string, unknown>, query: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const page = Math.min(100000, Math.max(1, Number(query.page) || 1))
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20))
    const where = { hostUserId: userId }
    const [total, rows] = await Promise.all([
      this.core.db.petVisit.count({ where }),
      this.core.db.petVisit.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])
    const ids = Array.from(new Set(rows.map(r => r.visitorUserId)))
    const [names, pets] = await Promise.all([
      this.core.getUserNames(ids),
      ids.length ? this.core.db.pet.findMany({ where: { userId: { in: ids } } }) : [],
    ])
    const petMap: Record<string, string> = {}
    for (const p of pets) petMap[String(p.userId)] = p.name
    return {
      list: rows.map(r => ({
        id: r.id,
        visitorUserId: String(r.visitorUserId),
        name: names[String(r.visitorUserId)] || '星旅人',
        petName: petMap[String(r.visitorUserId)] || '',
        action: r.action,
        outcomeKey: r.outcomeKey,
        outcomeName:
          (PRANK_OUTCOMES.find(o => o.key === r.outcomeKey) || { name: '' }).name || '',
        coinsDelta: r.coinsDelta,
        cleaned: r.cleaned,
        visitDay: r.visitDay,
        createdAt: r.createdAt,
      })),
      total,
      page,
      pageSize,
    }
  }

  async visit(auth: Record<string, unknown>, otherRaw: string) {
    await this.assertSocial()
    const userId = this.core.uidOf(auth)
    const otherId = this.parseUid(otherRaw)
    if (otherId === userId) throw new PetException(PET_CODES.INVALID_PARAM, '不能串门自己家')
    const pet = await this.core.getPet(otherId)
    if (!pet) throw new PetException(PET_CODES.INVALID_PARAM, '对方还没有领养宠物')
    if (!pet.privacyVisit) throw new PetException(PET_CODES.VISIT_FORBIDDEN, '对方暂时不想被串门')
    const today = dayKey()
    const count = await this.core.db.petVisit.count({
      where: { visitorUserId: userId, action: 'visit', visitDay: today },
    })
    if (count >= 5) throw new PetException(PET_CODES.DAILY_LIMIT, '今天串门 5 次啦，歇一会儿')
    await this.core.db.petVisit.create({
      data: {
        id: genId(),
        hostUserId: otherId,
        visitorUserId: userId,
        action: 'visit',
        visitDay: today,
      },
    })
    const myName = await this.core.getUserName(userId)
    await this.core.addEvent(otherId, 'visit', `${myName} 来家里坐了一会儿`)
    await this.core.addNotification(otherId, 'visit', `${myName} 来串门了`, '有朋友来小窝坐了一会儿', {
      userId: String(userId),
    })
    pushUser(otherId, 'pet.visit', { userId: String(userId), name: myName })
    return { ok: true, visitToday: count + 1 }
  }

  async prank(auth: Record<string, unknown>, otherRaw: string) {
    await this.assertSocial()
    const userId = this.core.uidOf(auth)
    const otherId = this.parseUid(otherRaw)
    if (otherId === userId) throw new PetException(PET_CODES.INVALID_PARAM, '不能拆自己家')
    const pet = await this.core.getPet(otherId)
    if (!pet) throw new PetException(PET_CODES.INVALID_PARAM, '对方还没有领养宠物')
    const today = dayKey()
    const [daily, samePair] = await Promise.all([
      this.core.db.petVisit.count({
        where: { visitorUserId: userId, action: 'prank', visitDay: today },
      }),
      this.core.db.petVisit.count({
        where: { visitorUserId: userId, hostUserId: otherId, action: 'prank', visitDay: today },
      }),
    ])
    if (daily >= 3) throw new PetException(PET_CODES.DAILY_LIMIT, '今天已经搞了 3 次破坏')
    if (samePair > 0) throw new PetException(PET_CODES.DAILY_LIMIT, '今天已经捉弄过这位朋友了')

    const targetWallet = await this.core.getWallet(otherId)
    const shield = targetWallet.shieldUntil && new Date(targetWallet.shieldUntil).getTime() > Date.now()
    const outcome = shield ? PRANK_OUTCOMES[4] : pickWeighted(PRANK_OUTCOMES)
    const myName = await this.core.getUserName(userId)
    if (outcome.key === 'shield') {
      await this.core.db.petVisit.create({
        data: {
          id: genId(),
          hostUserId: otherId,
          visitorUserId: userId,
          action: 'prank',
          outcomeKey: 'shield',
          coinsDelta: 0,
          visitDay: today,
        },
      })
      await this.core.addEvent(otherId, 'prank', '有朋友撞上了护盾，弹回去了')
      await this.core.addNotification(otherId, 'prank', `${myName} 来拆家，被护盾弹回去了`, '护盾挡住了这次拆家', {
        userId: String(userId),
      })
      pushUser(otherId, 'pet.shield_block', { userId: String(userId) })
      return { outcome: { key: 'shield', name: outcome.name }, coinsDelta: 0, shield: true, targetCoins: targetWallet.coins }
    }

    let coinsDelta = 0
    if (outcome.rate > 0) {
      const amount = Math.min(
        Math.floor(targetWallet.coins * outcome.rate),
        outcome.cap,
        Math.floor(targetWallet.coins * 0.05),
        20
      )
      coinsDelta = Math.max(0, amount)
    }

    let finalWallet = targetWallet
    await this.core.db.$transaction(async tx => {
      if (coinsDelta > 0) {
        finalWallet = await this.core.addCoins(tx, otherId, -coinsDelta, 'prank_loss', null, '被拆家')
        await this.core.addCoins(tx, userId, coinsDelta, 'prank_gain', null, '拆家所得')
      }
      await tx.petVisit.create({
        data: {
          id: genId(),
          hostUserId: otherId,
          visitorUserId: userId,
          action: 'prank',
          outcomeKey: outcome.key,
          coinsDelta,
          visitDay: today,
        },
      })
    })
    await this.core.addEvent(
      otherId,
      'prank',
      coinsDelta > 0 ? `${myName} 来拆家，拿走了 ${coinsDelta} 金币` : `${myName} 来拆家，被你当场抓住`
    )
    await this.core.addNotification(
      otherId,
      'prank',
      coinsDelta > 0 ? `${myName} 来拆家，拿走了 ${coinsDelta} 金币` : `${myName} 来拆家，被你当场抓住`,
      coinsDelta > 0 ? '小窝的金币少了，记得去收拾一下' : '还好及时发现了',
      { userId: String(userId), coinsDelta }
    )
    if (coinsDelta > 0) {
      pushUser(otherId, 'pet.prank', { userId: String(userId), name: myName, coinsDelta })
    }
    return {
      outcome: { key: outcome.key, name: outcome.name },
      coinsDelta,
      shield: false,
      targetCoins: finalWallet.coins,
    }
  }

  async clean(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const pet = await this.core.requireIdlePet(userId)
    const visitId = String(body.visitId || '')
    const visit = await this.core.db.petVisit.findUnique({ where: { id: visitId } })
    if (!visit || visit.hostUserId !== userId) {
      throw new PetException(PET_CODES.NOT_OWNER, '这不是你家的记录')
    }
    if (visit.action !== 'prank' || visit.cleaned) {
      throw new PetException(PET_CODES.INVALID_PARAM, '没有需要收拾的破坏')
    }
    const today = dayKey()
    const cleanedToday = await this.core.db.petVisit.count({
      where: { hostUserId: userId, cleaned: true, visitDay: today },
    })
    if (cleanedToday >= 3) throw new PetException(PET_CODES.DAILY_LIMIT, '今天已经收拾 3 次啦')
    const res = await this.core.db.$transaction(async tx => {
      await tx.petVisit.update({ where: { id: visit.id }, data: { cleaned: true } })
      const grown = await this.core.applyGrowth(tx, pet, 2)
      const wallet = await this.core.addCoins(tx, userId, 5, 'clean', null, '收拾屋子')
      return { pet: grown.pet, wallet, levelUp: grown.levelUp }
    })
    await this.core.addEvent(userId, 'clean')
    await this.core.checkSkins(userId, res.pet)
    return {
      wallet: walletView(res.wallet),
      pet: petView(res.pet),
      reward: { growth: 2, coins: 5 },
    }
  }

  async privacy(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const pet = await this.core.requirePet(userId)
    const allowVisit = body.allowVisit !== false
    const updated = await this.core.db.pet.update({
      where: { id: pet.id },
      data: { privacyVisit: allowVisit },
    })
    return { privacyVisit: updated.privacyVisit }
  }
}
