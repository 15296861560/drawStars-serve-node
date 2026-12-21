/**
 * 星旅萌宠演示数据 seed（幂等，可重复执行）
 * 覆盖：皮肤字典 / 五组配置 / 演示用户与宠物 / 钱包背包 / 结伴与互喂 / 访客破坏 /
 *       五子棋历史 / 足迹 / 皮肤解锁 / 内容审核 / 近 7 日统计
 * Run: npm run prisma:seed-pet
 */
import { createHash } from 'crypto'
import { PrismaClient, Prisma } from '@prisma/client'
import { PET_CONFIG_DEFAULTS, PET_SKINS } from '../src/nest/modules/pet/pet.constants'
import { repairEconomyPrizes } from '../src/nest/modules/pet/pet.util'

const prisma = new PrismaClient()
const DAY = 86400000

const sid = (name: string) => createHash('md5').update('pet_seed:' + name).digest('hex')

const shift = (days: number) => new Date(Date.now() + days * DAY)

function dayKeyOf(base: Date = new Date(), offset = 0): string {
  const t = new Date(base.getTime() + offset * DAY + 8 * 3600 * 1000)
  const y = t.getUTCFullYear()
  const m = String(t.getUTCMonth() + 1).padStart(2, '0')
  const d = String(t.getUTCDate()).padStart(2, '0')
  return `${y}${m}${d}`
}

function dateOnly(base = new Date()): Date {
  const t = new Date(base.getTime() + 8 * 3600 * 1000)
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()))
}

const TODAY = dayKeyOf()
const PAIR = (a: bigint, b: bigint) => (a < b ? { userAId: a, userBId: b } : { userAId: b, userBId: a })

const PET_NAMES = ['团子', '麻薯', '奶盖', '年糕', '布丁', '星星']
const USER_NAMES = ['星野', '南栀', '拾光', '小满', '海盐', '晚风']

async function ensureUsers(): Promise<bigint[]> {
  const exist = await prisma.user.findMany({
    orderBy: { id: 'asc' },
    take: 6,
    select: { id: true },
  })
  const ids = exist.map(u => u.id)
  let idx = 1
  while (ids.length < 6) {
    const n = idx++
    const created = await prisma.user.create({
      data: {
        name: `萌宠体验官${n}`,
        phone: `petdemo${n}`,
        accountAlias: USER_NAMES[(n - 1) % USER_NAMES.length],
        status: 'active',
        createTime: BigInt(Date.now()),
        updateTime: BigInt(Date.now()),
      },
    })
    ids.push(created.id)
  }
  return ids
}

async function seedConfigs() {
  const groups: Record<string, unknown> = {
    ...PET_CONFIG_DEFAULTS,
    skin: { showLocked: true, fragmentEnabled: false },
  }
  for (const [key, value] of Object.entries(groups)) {
    const exist = await prisma.petConfig.findUnique({ where: { key } })
    if (!exist) {
      await prisma.petConfig.create({ data: { key, value: value as Prisma.InputJsonValue } })
      continue
    }
    // 已存在配置不覆盖运营改动；仅修复 economy 奖池中历史乱码的名称
    if (key === 'economy' && exist.value && typeof exist.value === 'object') {
      const stored = exist.value as Record<string, unknown>
      const repaired = repairEconomyPrizes(stored)
      if (JSON.stringify(repaired) !== JSON.stringify(stored)) {
        await prisma.petConfig.update({
          where: { key },
          data: { value: repaired as Prisma.InputJsonValue },
        })
      }
    }
  }
  console.log(`[pet] configs: ${Object.keys(groups).join(', ')}`)
}

async function seedSkins() {
  for (const skin of PET_SKINS) {
    await prisma.petSkin.upsert({
      where: { skinKey: skin.skinKey },
      create: {
        id: sid('skin:' + skin.skinKey),
        skinKey: skin.skinKey,
        species: skin.species,
        name: skin.name,
        unlockType: skin.unlockType,
        unlockValue: skin.unlockValue,
        assetKey: `skin_${skin.skinKey}`,
        copywriting: skin.copywriting,
        status: 1,
        sort: skin.sort,
      },
      update: {
        name: skin.name,
        unlockValue: skin.unlockValue,
        copywriting: skin.copywriting,
        sort: skin.sort,
        status: 1,
      },
    })
  }
  console.log(`[pet] skins: ${PET_SKINS.length}`)
}

async function seedUsersAndPets(users: bigint[]) {
  const seedUid = process.env.PET_SEED_UID ? BigInt(process.env.PET_SEED_UID) : users[0]
  const levels = [6, 12, 3, 9, 2]
  const coins = [500, 320, 180, 260, 90]
  const speciesList = ['cat', 'dog', 'cat', 'dog', 'cat']

  for (let i = 0; i < 5; i++) {
    const userId = users[i]
    const species = speciesList[i]
    const skinKey = species === 'dog' ? 'dog_origin' : 'cat_origin'
    const name = i === 0 ? '团子' : PET_NAMES[i]
    await prisma.pet.upsert({
      where: { userId },
      create: {
        id: sid('pet:' + userId),
        userId,
        species,
        name,
        skinKey,
        level: levels[i],
        growth: 30 + i * 15,
        winPoints: i === 1 ? 60 : 0,
        stamina: 80 - i * 5,
        staminaUpdatedAt: new Date(),
        intimacy: 12 + i * 7,
        status: 'idle',
        lastStrokeDay: i === 0 ? dayKeyOf(new Date(), -1) : null,
        adoptAt: shift(-(20 - i * 2)),
        privacyVisit: true,
      },
      update: {
        name,
        species,
        level: levels[i],
        status: 'idle',
      },
    })
    await prisma.petWallet.upsert({
      where: { userId },
      create: { userId, coins: coins[i], lastCollectAt: shift(-(i + 1) * 0.02), lotteryPity: i },
      update: { coins: coins[i] },
    })
    await prisma.petInventory.upsert({
      where: { userId_itemKey: { userId, itemKey: 'cat_food' } },
      create: { id: sid(`inv:${userId}:cat_food`), userId, itemKey: 'cat_food', qty: 3 + i },
      update: { qty: 3 + i },
    })
    await prisma.petInventory.upsert({
      where: { userId_itemKey: { userId, itemKey: 'can' } },
      create: { id: sid(`inv:${userId}:can`), userId, itemKey: 'can', qty: 2 },
      update: { qty: 2 },
    })
    await prisma.petInventory.upsert({
      where: { userId_itemKey: { userId, itemKey: 'fish' } },
      create: { id: sid(`inv:${userId}:fish`), userId, itemKey: 'fish', qty: 1 },
      update: { qty: 1 },
    })
    await prisma.petSkinUnlock.upsert({
      where: { userId_skinKey: { userId, skinKey } },
      create: { id: sid(`unlock:${userId}:${skinKey}`), userId, skinKey },
      update: {},
    })
  }
  console.log(`[pet] pets/users: 5 pets for ${users.slice(0, 5).join(',')}; seedUid=${seedUid}`)
  return seedUid
}

async function seedLedger(seedUid: bigint) {
  const rows = [
    { key: 'adopt', delta: 100, source: 'adopt', remark: '领养礼金', days: -2, hours: 0 },
    { key: 'travel', delta: 120, source: 'travel_reward', remark: '出游奖励', days: -1, hours: -3 },
    { key: 'feed', delta: -20, source: 'feed', remark: '购买小鱼干', days: -1, hours: -1 },
    { key: 'lottery', delta: -50, source: 'lottery', remark: '抽奖', days: 0, hours: -2 },
  ]
  let balance = 500
  for (const r of rows) {
    const id = sid('ledger:' + r.key)
    const exists = await prisma.petCoinLedger.findUnique({ where: { id } })
    if (exists) continue
    const createdAt = new Date(Date.now() + r.days * DAY + r.hours * 3600000)
    await prisma.petCoinLedger.create({
      data: {
        id,
        userId: seedUid,
        delta: r.delta,
        balanceAfter: balance,
        source: r.source,
        remark: r.remark,
        createdAt,
      },
    })
    balance += r.delta
  }
  console.log('[pet] ledger: 4 rows')
}

async function seedFeedLogs(seedUid: bigint) {
  const pet = await prisma.pet.findUnique({ where: { userId: seedUid } })
  if (!pet) return
  for (let i = 0; i < 3; i++) {
    const id = sid(`feed:${seedUid}:${i}`)
    await prisma.petFeedLog.upsert({
      where: { id },
      create: {
        id,
        petId: pet.id,
        ownerUserId: seedUid,
        actorUserId: seedUid,
        itemKey: i === 2 ? 'fish' : 'cat_food',
        coinCost: i === 2 ? 0 : 20,
        growthDelta: i === 2 ? 20 : 10,
        staminaDelta: i === 2 ? 10 : 5,
        intimacyDelta: 0,
        feedDay: dayKeyOf(new Date(), -i),
        createdAt: shift(-i),
      },
      update: {},
    })
  }
  console.log('[pet] feed logs: 3 rows')
}

async function seedSocial(users: bigint[]) {
  const [a, b, c] = users
  // 1 组 10 天结伴（已 bonded），1 组 3 天 streak
  const bond1 = PAIR(a, b)
  await prisma.petFriend.upsert({
    where: { userAId_userBId: bond1 },
    create: {
      id: sid('bond:a-b'),
      ...bond1,
      status: 'bonded',
      streakDays: 10,
      lastMutualDay: TODAY,
      bondedAt: shift(-10),
      buffDay: TODAY,
    },
    update: { status: 'bonded', streakDays: 10, lastMutualDay: TODAY, buffDay: TODAY },
  })
  const bond2 = PAIR(a, c)
  await prisma.petFriend.upsert({
    where: { userAId_userBId: bond2 },
    create: {
      id: sid('bond:a-c'),
      ...bond2,
      status: 'streak',
      streakDays: 3,
      lastMutualDay: TODAY,
      buffDay: TODAY,
    },
    update: { status: 'streak', streakDays: 3, lastMutualDay: TODAY, buffDay: TODAY },
  })

  // 双向互喂（今日）5 条
  const feeds = [
    [b, a],
    [a, b],
    [c, a],
    [a, c],
    [b, c],
  ]
  for (let i = 0; i < feeds.length; i++) {
    const [from, to] = feeds[i]
    await prisma.petFriendFeed.upsert({
      where: { fromUserId_toUserId_feedDay: { fromUserId: from, toUserId: to, feedDay: TODAY } },
      create: {
        id: sid(`friendfeed:${from}:${to}`),
        fromUserId: from,
        toUserId: to,
        feedDay: TODAY,
      },
      update: {},
    })
  }

  // 访客 / 破坏 6 条
  const visits = [
    { key: 'v1', host: a, visitor: b, action: 'visit', outcome: '', coins: 0, cleaned: false, day: 0 },
    { key: 'v2', host: a, visitor: c, action: 'prank', outcome: 'small', coins: 6, cleaned: false, day: 0 },
    { key: 'v3', host: a, visitor: b, action: 'prank', outcome: 'mid', coins: 12, cleaned: false, day: -1 },
    { key: 'v4', host: b, visitor: a, action: 'visit', outcome: '', coins: 0, cleaned: false, day: -1 },
    { key: 'v5', host: a, visitor: c, action: 'prank', outcome: 'fail', coins: 0, cleaned: true, day: -2 },
    { key: 'v6', host: c, visitor: b, action: 'visit', outcome: '', coins: 0, cleaned: false, day: -2 },
  ]
  for (const v of visits) {
    const id = sid('visit:' + v.key)
    await prisma.petVisit.upsert({
      where: { id },
      create: {
        id,
        hostUserId: v.host,
        visitorUserId: v.visitor,
        action: v.action,
        outcomeKey: v.outcome,
        coinsDelta: v.coins,
        cleaned: v.cleaned,
        visitDay: dayKeyOf(new Date(), v.day),
        createdAt: shift(v.day),
      },
      update: {},
    })
  }

  // 3 场五子棋历史：1 胜 1 负 1 和
  const matches = [
    { key: 'win', black: a, white: b, winner: a, reason: 'five', day: -1 },
    { key: 'lose', black: b, white: a, winner: b, reason: 'five', day: -2 },
    { key: 'draw', black: a, white: c, winner: null as bigint | null, reason: 'draw', day: -3 },
  ]
  for (const m of matches) {
    const id = sid('match:' + m.key)
    await prisma.petGomokuMatch.upsert({
      where: { id },
      create: {
        id,
        blackUserId: m.black,
        whiteUserId: m.white,
        bet: 10,
        status: 'finished',
        boardJson: Array.from({ length: 15 }, () => Array(15).fill(0)) as unknown as Prisma.InputJsonValue,
        movesJson: [] as unknown as Prisma.InputJsonValue,
        winnerUserId: m.winner,
        finishReason: m.reason,
        startedAt: shift(m.day),
        endedAt: new Date(shift(m.day).getTime() + 6 * 60000),
        createdAt: shift(m.day),
      },
      update: {},
    })
  }
  console.log('[pet] social: 2 bonds / 5 mutual feeds / 6 visits / 3 gomoku')
}

async function seedEventsAndSkins(seedUid: bigint) {
  const events = [
    { key: 'e1', type: 'adopt', title: '团子跟你回家了', day: -2 },
    { key: 'e2', type: 'feed', title: '吃到好吃的，眼睛都亮了', day: -1 },
    { key: 'e3', type: 'travel_return', title: '旅行回来了，带了一身风', day: 0 },
  ]
  for (const e of events) {
    const id = sid('event:' + e.key)
    await prisma.petEventLog.upsert({
      where: { id },
      create: {
        id,
        userId: seedUid,
        type: e.type,
        title: e.title,
        createdAt: shift(e.day),
      },
      update: {},
    })
  }
  for (const skinKey of ['friend_medal', 'star_sleepy', 'warm_dango']) {
    await prisma.petSkinUnlock.upsert({
      where: { userId_skinKey: { userId: seedUid, skinKey } },
      create: { id: sid(`unlock:${seedUid}:${skinKey}`), userId: seedUid, skinKey },
      update: {},
    })
  }
  console.log('[pet] events: 3 / extra skins: 3')
}

async function seedTravel(seedUid: bigint) {
  const pet = await prisma.pet.findUnique({ where: { userId: seedUid } })
  if (!pet) return
  const id = sid('travel:done')
  await prisma.petTravel.upsert({
    where: { id },
    create: {
      id,
      petId: pet.id,
      userId: seedUid,
      destinationKey: 'seaside',
      durationKey: 't120',
      startedAt: shift(-1),
      endsAt: new Date(shift(-1).getTime() + 2 * 3600000),
      status: 'claimed',
      rewardJson: {
        coins: 126,
        items: [{ itemKey: 'can', qty: 1 }],
        growth: 8,
        postcard: '沙滩上捡到一枚会发光的贝壳，替你收好了。',
        fishBuff: false,
      } as Prisma.InputJsonValue,
      postcardKey: 'seaside',
      claimedAt: new Date(shift(-1).getTime() + 2.2 * 3600000),
      claimType: 'manual',
      createdAt: shift(-1),
    },
    update: {},
  })
  console.log('[pet] travel: 1 claimed')
}

async function seedAudit(users: bigint[]) {
  const pets = await prisma.pet.findMany({ where: { userId: { in: users.slice(0, 3) } } })
  const rows = [
    { key: 'a1', status: 'pending', content: '大魔王', note: null as string | null },
    { key: 'a2', status: 'approved', content: '团子', note: '审核通过' },
    { key: 'a3', status: 'rejected', content: '坏名字', note: '强制改名：小星星' },
  ]
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const pet = pets[i % Math.max(1, pets.length)]
    if (!pet) continue
    await prisma.petAudit.upsert({
      where: { id: sid('audit:' + r.key) },
      create: {
        id: sid('audit:' + r.key),
        userId: pet.userId,
        petId: pet.id,
        type: 'report',
        content: r.content,
        status: r.status,
        note: r.note,
        handledBy: r.status === 'pending' ? null : 'admin',
        createdAt: shift(-i),
      },
      update: {},
    })
  }
  console.log('[pet] audit: 3 rows')
}

async function seedStats() {
  for (let i = 0; i < 7; i++) {
    const date = dateOnly(new Date(Date.now() - i * DAY))
    const seed = 20 + i * 3
    await prisma.petDailyStat.upsert({
      where: { date },
      create: {
        date,
        petUsers: 30 + i,
        newAdoptions: 2 + (i % 4),
        interactions: seed * 4,
        coinProduce: seed * 30,
        coinConsume: seed * 22,
        gomokuMatches: 3 + (i % 3),
        starExchange: 4 + (i % 5),
        coinFromStar: (4 + (i % 5)) * 100,
      },
      update: {
        petUsers: 30 + i,
        newAdoptions: 2 + (i % 4),
        interactions: seed * 4,
        coinProduce: seed * 30,
        coinConsume: seed * 22,
        gomokuMatches: 3 + (i % 3),
      },
    })
  }
  console.log('[pet] daily stats: 7 rows')
}

async function main() {
  console.log('=== 星旅萌宠 seed 开始 ===')
  const users = await ensureUsers()
  await seedConfigs()
  await seedSkins()
  const seedUid = await seedUsersAndPets(users)
  await seedLedger(seedUid)
  await seedFeedLogs(seedUid)
  await seedSocial(users)
  await seedEventsAndSkins(seedUid)
  await seedTravel(seedUid)
  await seedAudit(users)
  await seedStats()
  console.log(`=== seed 完成：seedUid=${seedUid}，用户：${users.join(',')} ===`)
}

main()
  .catch(err => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
