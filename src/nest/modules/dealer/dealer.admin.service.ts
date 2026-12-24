/**
 * 发牌助手 PC 管理端服务（PRD 4.12 / 7.1.4）
 * - 鉴权：x-admin-key（config.admin_key，PC 管理员更高配置权限）
 * - 回包：{ code: 0, msg: 'ok', data }；业务异常抛 DealerException
 * - 内置版型 / 身份库 / 规则文档 / 参数配置的 CRUD 复用 DealerCatalogService
 * - 本服务负责：全量房间 / 轮次 / 投注 / 流水查询与数据统计
 */
import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import config from '../../../config/publish-config'
import { PrismaService } from '../../prisma/prisma.service'
import { DealerCatalogService } from './dealer.catalog.service'
import { CAMP_NAMES, DEALER_CODES } from './dealer.data'
import { clampInt, dayKey, pageArgs } from './dealer.util'

function boardNameOf(snapshot: unknown): { name: string; playerCount: number } {
  const raw = (snapshot || {}) as Record<string, unknown>
  return {
    name: String(raw.name || '未命名版型'),
    playerCount: Math.floor(Number(raw.playerCount) || 0),
  }
}

function campName(camp?: string | null): string {
  if (!camp) return ''
  return CAMP_NAMES[camp as keyof typeof CAMP_NAMES] || ''
}

/** 脱敏身份键（管理端列表展示） */
function maskKey(key?: string | null): string {
  const s = String(key || '')
  if (s.length <= 8) return s
  return s.slice(0, 5) + '****' + s.slice(-3)
}

function dateText(ms: number): string {
  const d = new Date(ms + 8 * 3600 * 1000)
  const pad = (n: number) => (n < 10 ? '0' + n : String(n))
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
}

@Injectable()
export class DealerAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: DealerCatalogService
  ) {}

  get db() {
    return this.prisma.client
  }

  private ok(data: unknown) {
    return { code: 0, msg: 'ok', data: data ?? {} }
  }

  checkAdminKey(key: unknown): boolean {
    return typeof key === 'string' && key.length > 0 && key === config.admin_key
  }

  /* ======================== 配置 ======================== */

  async getConfig() {
    const [runtime, raw] = await Promise.all([
      this.catalog.getRuntimeConfig(),
      this.catalog.getRawConfigMap(),
    ])
    return this.ok({ config: runtime, raw })
  }

  async updateConfig(body: unknown) {
    const src =
      body && typeof body === 'object' && (body as Record<string, unknown>).config
        ? (body as Record<string, unknown>).config
        : body
    const runtime = await this.catalog.updateRuntimeConfig(src)
    return this.ok({ config: runtime })
  }

  /* ======================== 全量记录查询 ======================== */

  async rooms(query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageArgs(query)
    const where: Prisma.DealerRoomWhereInput = {}
    const status = String(query.status || '')
    if (status) where.status = status
    const q = String(query.q || query.roomNo || '').trim()
    if (q) where.roomNo = { contains: q }
    const gameKey = String(query.game || query.gameKey || '')
    if (gameKey) where.gameKey = gameKey
    const [total, rows] = await Promise.all([
      this.db.dealerRoom.count({ where }),
      this.db.dealerRoom.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
    ])
    const ids = rows.map(r => r.id)
    const [hostMembers, activeMembers, roundCounts] = await Promise.all([
      this.db.dealerMember.findMany({
        where: { roomId: { in: ids }, role: 'host' },
        select: { roomId: true, name: true, clientKey: true },
      }),
      this.db.dealerMember.findMany({
        where: { roomId: { in: ids }, leftAt: null, seatNo: { not: null } },
        select: { roomId: true },
      }),
      this.db.dealerRound.findMany({
        where: { roomId: { in: ids } },
        select: { roomId: true },
      }),
    ])
    const hostMap = new Map(hostMembers.map(m => [m.roomId, m]))
    const seatedCount = new Map<string, number>()
    for (const m of activeMembers) seatedCount.set(m.roomId, (seatedCount.get(m.roomId) || 0) + 1)
    const roundCount = new Map<string, number>()
    for (const r of roundCounts) roundCount.set(r.roomId, (roundCount.get(r.roomId) || 0) + 1)
    const items = rows.map(r => {
      const board = boardNameOf(r.boardSnapshot)
      const host = hostMap.get(r.id)
      return {
        id: r.id,
        roomNo: r.roomNo,
        gameKey: r.gameKey,
        status: r.status,
        boardName: board.name,
        playerCount: board.playerCount,
        boardSource: r.boardSource,
        hostName: host ? host.name : '',
        hostKeyMask: host ? maskKey(host.clientKey) : '',
        seatedCount: seatedCount.get(r.id) || 0,
        roundCount: roundCount.get(r.id) || 0,
        betEnabled: !!r.betEnabled,
        currentRoundNo: r.currentRoundNo,
        createdAt: r.createdAt.getTime(),
        createdAtText: dateText(r.createdAt.getTime()),
        updatedAt: r.updatedAt.getTime(),
        closedAt: r.closedAt ? r.closedAt.getTime() : null,
      }
    })
    return this.ok({ items, total, page, pageSize })
  }

  async rounds(query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageArgs(query)
    const status = String(query.status || '')
    const q = String(query.q || query.roomNo || '').trim()
    let roomIds: string[] | null = null
    if (q) {
      const rooms = await this.db.dealerRoom.findMany({
        where: { roomNo: { contains: q } },
        select: { id: true },
      })
      roomIds = rooms.map(r => r.id)
      if (!roomIds.length) return this.ok({ items: [], total: 0, page, pageSize })
    }
    const where: Prisma.DealerRoundWhereInput = {}
    if (status) where.status = status
    if (roomIds) where.roomId = { in: roomIds }
    const [total, rows] = await Promise.all([
      this.db.dealerRound.count({ where }),
      this.db.dealerRound.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip,
        take,
      }),
    ])
    const rIds = rows.map(r => r.id)
    const rRoomIds = Array.from(new Set(rows.map(r => r.roomId)))
    const [rooms, bets, assignments, detail] = await Promise.all([
      this.db.dealerRoom.findMany({ where: { id: { in: rRoomIds } }, select: { id: true, roomNo: true, boardSnapshot: true } }),
      this.db.dealerBet.findMany({ where: { roundId: { in: rIds } }, select: { roundId: true, status: true, stake: true } }),
      this.db.dealerAssignment.count({ where: { roundId: { in: rIds } } }),
      this.db.dealerAssignment.groupBy({
        by: ['roundId'],
        where: { roundId: { in: rIds } },
        _count: { _all: true },
      }),
    ])
    const roomMap = new Map(rooms.map(r => [r.id, r]))
    const betCount = new Map<string, number>()
    const betStake = new Map<string, number>()
    for (const b of bets) {
      if (b.status === 'withdrawn') continue
      betCount.set(b.roundId, (betCount.get(b.roundId) || 0) + 1)
      betStake.set(b.roundId, (betStake.get(b.roundId) || 0) + b.stake)
    }
    const seatCount = new Map(detail.map(d => [d.roundId, d._count._all]))
    const items = rows.map(r => {
      const room = roomMap.get(r.roomId)
      const board = boardNameOf(r.boardSnapshot || (room && room.boardSnapshot))
      const finishedAt = r.finishedAt ? r.finishedAt.getTime() : null
      return {
        id: r.id,
        roomId: r.roomId,
        roomNo: room ? room.roomNo : '',
        roundNo: r.roundNo,
        status: r.status,
        boardName: board.name,
        playerCount: board.playerCount,
        seatCount: seatCount.get(r.id) || 0,
        winningCamp: r.winningCamp || '',
        winningCampName: campName(r.winningCamp),
        betCount: betCount.get(r.id) || 0,
        betStake: betStake.get(r.id) || 0,
        dealtAt: r.dealtAt ? r.dealtAt.getTime() : null,
        finishedAt,
        finishedAtText: finishedAt ? dateText(finishedAt) : '',
        createdAt: r.createdAt.getTime(),
        createdAtText: dateText(r.createdAt.getTime()),
        settledBy: r.settledByClientKey ? maskKey(r.settledByClientKey) : '',
      }
    })
    return this.ok({ items, total, page, pageSize, assignmentCount: assignments })
  }

  async bets(query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageArgs(query)
    const where: Prisma.DealerBetWhereInput = {}
    const status = String(query.status || '')
    if (status) where.status = status
    const q = String(query.q || query.roomNo || '').trim()
    if (q) {
      const rooms = await this.db.dealerRoom.findMany({
        where: { roomNo: { contains: q } },
        select: { id: true },
      })
      const roomIds = rooms.map(r => r.id)
      if (!roomIds.length) return this.ok({ items: [], total: 0, page, pageSize })
      where.roomId = { in: roomIds }
    }
    const [total, rows] = await Promise.all([
      this.db.dealerBet.count({ where }),
      this.db.dealerBet.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
    ])
    const roomIds = Array.from(new Set(rows.map(r => r.roomId)))
    const roundIds = Array.from(new Set(rows.map(r => r.roundId)))
    const memberIds = Array.from(new Set(rows.map(r => r.memberId)))
    const [rooms, rounds, members] = await Promise.all([
      this.db.dealerRoom.findMany({ where: { id: { in: roomIds } }, select: { id: true, roomNo: true, boardSnapshot: true } }),
      this.db.dealerRound.findMany({ where: { id: { in: roundIds } }, select: { id: true, roundNo: true, boardSnapshot: true } }),
      this.db.dealerMember.findMany({ where: { id: { in: memberIds } }, select: { id: true, name: true } }),
    ])
    const roomMap = new Map(rooms.map(r => [r.id, r]))
    const roundMap = new Map(rounds.map(r => [r.id, r]))
    const memberMap = new Map(members.map(m => [m.id, m.name]))
    const items = rows.map(b => {
      const room = roomMap.get(b.roomId)
      const round = roundMap.get(b.roundId)
      const board = boardNameOf((round && round.boardSnapshot) || (room && room.boardSnapshot))
      return {
        id: b.id,
        roomId: b.roomId,
        roomNo: room ? room.roomNo : '',
        roundId: b.roundId,
        roundNo: round ? round.roundNo : 0,
        boardName: board.name,
        playerCount: board.playerCount,
        memberId: b.memberId,
        memberName: memberMap.get(b.memberId) || '星友',
        memberKeyMask: maskKey(b.clientKey),
        seatNo: b.seatNo,
        tier: b.tier,
        stake: b.stake,
        status: b.status,
        payout: b.payout,
        net: b.net,
        betDay: b.betDay,
        createdAt: b.createdAt.getTime(),
        createdAtText: dateText(b.createdAt.getTime()),
        settledAt: b.settledAt ? b.settledAt.getTime() : null,
      }
    })
    return this.ok({ items, total, page, pageSize })
  }

  async ledgers(query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageArgs(query)
    const where: Prisma.DealerScoreLedgerWhereInput = {}
    const kind = String(query.kind || '')
    if (kind) where.kind = kind
    const day = String(query.day || '')
    if (day) where.day = day
    const [total, rows] = await Promise.all([
      this.db.dealerScoreLedger.count({ where }),
      this.db.dealerScoreLedger.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip,
        take,
      }),
    ])
    const roomIds = Array.from(new Set(rows.map(r => r.roomId)))
    const roundIds = Array.from(new Set(rows.map(r => r.roundId)))
    const memberIds = Array.from(new Set(rows.map(r => r.memberId)))
    const [rooms, rounds, members] = await Promise.all([
      this.db.dealerRoom.findMany({ where: { id: { in: roomIds } }, select: { id: true, roomNo: true } }),
      this.db.dealerRound.findMany({ where: { id: { in: roundIds } }, select: { id: true, roundNo: true } }),
      this.db.dealerMember.findMany({ where: { id: { in: memberIds } }, select: { id: true, name: true } }),
    ])
    const roomMap = new Map(rooms.map(r => [r.id, r.roomNo]))
    const roundMap = new Map(rounds.map(r => [r.id, r.roundNo]))
    const memberMap = new Map(members.map(m => [m.id, m.name]))
    return this.ok({
      items: rows.map(l => ({
        id: l.id,
        roomNo: roomMap.get(l.roomId) || '',
        roundNo: roundMap.get(l.roundId) || 0,
        memberId: l.memberId,
        memberName: memberMap.get(l.memberId) || '星友',
        memberKeyMask: maskKey(l.clientKey),
        kind: l.kind,
        delta: l.delta,
        expected: l.expected,
        meta: l.meta || null,
        day: l.day,
        createdAt: l.createdAt.getTime(),
        createdAtText: dateText(l.createdAt.getTime()),
      })),
      total,
      page,
      pageSize,
    })
  }

  /* ======================== 数据统计 ======================== */

  async stats(query: Record<string, unknown>) {
    const days = clampInt(query.days, 1, 90, 14)
    const gameKey = String(query.game || query.gameKey || 'werewolf')
    const [rooms, rounds, bets, trans] = await Promise.all([
      this.db.dealerRoom.findMany({
        where: { gameKey },
        select: { id: true, status: true, createdAt: true, boardSnapshot: true },
      }),
      this.db.dealerRound.findMany({
        select: { id: true, roomId: true, status: true, winningCamp: true, boardSnapshot: true, finishedAt: true, createdAt: true },
      }),
      this.db.dealerBet.findMany({ select: { roundId: true, status: true, stake: true, payout: true, net: true, clientKey: true, betDay: true } }),
      this.db.partyStarTrans.findMany({
        where: { source: { startsWith: 'dealer_' } },
        select: { source: true, amount: true, day: true },
      }),
    ])
    const roomMap = new Map(rooms.map(r => [r.id, r]))
    const gameRooms = new Set(rooms.map(r => r.id))
    const gameRounds = rounds.filter(r => gameRooms.has(r.roomId))
    const gameRoundIds = new Set(gameRounds.map(r => r.id))

    const roundsDealt = gameRounds.filter(r => ['dealt', 'settled', 'voided'].includes(r.status)).length
    const roundsSettled = gameRounds.filter(r => r.status === 'settled').length
    const roundsVoided = gameRounds.filter(r => r.status === 'voided').length
    const settledBase = roundsSettled + roundsVoided
    const settleRate = settledBase ? Math.round((roundsSettled / settledBase) * 1000) / 10 : 0

    const gameBets = bets.filter(b => gameRoundIds.has(b.roundId))
    let stake = 0
    let payout = 0
    let netUser = 0
    let winCount = 0
    let loseCount = 0
    const bettors = new Set<string>()
    for (const b of gameBets) {
      if (b.status !== 'withdrawn') {
        stake += b.stake
        bettors.add(b.clientKey)
      }
      if (b.status === 'won') {
        winCount++
        payout += b.payout
        netUser += b.net
      } else if (b.status === 'lost') {
        loseCount++
        netUser += b.net
      }
    }
    const decided = winCount + loseCount
    const hitRate = decided ? Math.round((winCount / decided) * 1000) / 10 : 0

    const flowBySource: Record<string, { count: number; amount: number }> = {}
    for (const t of trans) {
      const cur = flowBySource[t.source] || { count: 0, amount: 0 }
      cur.count += 1
      cur.amount += t.amount
      flowBySource[t.source] = cur
    }

    // 版型使用分布
    const boardCount = new Map<string, number>()
    for (const r of gameRounds) {
      const room = roomMap.get(r.roomId)
      const board = boardNameOf(r.boardSnapshot || (room && room.boardSnapshot))
      boardCount.set(board.name, (boardCount.get(board.name) || 0) + 1)
    }
    const boardTop = Array.from(boardCount.entries())
      .map(([name, count]) => ({ name, rounds: count }))
      .sort((a, b) => b.rounds - a.rounds)
      .slice(0, 10)

    const campDist: Record<string, number> = {}
    for (const r of gameRounds) {
      if (r.status === 'settled' && r.winningCamp) {
        campDist[r.winningCamp] = (campDist[r.winningCamp] || 0) + 1
      }
    }
    const campWinDist = Object.keys(CAMP_NAMES).map(key => ({
      camp: key,
      name: CAMP_NAMES[key as keyof typeof CAMP_NAMES],
      count: campDist[key] || 0,
    }))

    // 最近 N 天趋势
    const todayKey = dayKey()
    const dayKeys: string[] = []
    for (let i = days - 1; i >= 0; i--) dayKeys.push(dayKey(new Date(), -i))
    const dailyMap = new Map(dayKeys.map(d => [d, { day: d.slice(4, 6) + '-' + d.slice(6, 8), rooms: 0, rounds: 0, settled: 0, voided: 0, bets: 0, stake: 0 }]))
    for (const r of rooms) {
      const k = dayKey(r.createdAt)
      const row = dailyMap.get(k)
      if (row) row.rooms++
    }
    for (const r of gameRounds) {
      const t = r.finishedAt || r.createdAt
      const k = dayKey(new Date(t))
      const row = dailyMap.get(k)
      if (!row) continue
      if (['dealt', 'settled', 'voided'].includes(r.status)) row.rounds++
      if (r.status === 'settled') row.settled++
      if (r.status === 'voided') row.voided++
    }
    for (const b of gameBets) {
      if (b.status === 'withdrawn') continue
      const row = dailyMap.get(b.betDay)
      if (!row) continue
      row.bets++
      row.stake += b.stake
    }

    return this.ok({
      rangeDays: days,
      today: todayKey,
      totals: {
        rooms: rooms.length,
        activeRooms: rooms.filter(r => ['waiting', 'dealt', 'settled'].includes(r.status)).length,
        roundsDealt,
        roundsSettled,
        roundsVoided,
        settleRate,
      },
      betting: {
        bets: gameBets.filter(b => b.status !== 'withdrawn').length,
        bettors: bettors.size,
        stake,
        payout,
        netUser,
        winCount,
        loseCount,
        hitRate,
      },
      flows: flowBySource,
      boardTop,
      campWinDist,
      daily: dayKeys.map(k => dailyMap.get(k)!),
    })
  }
}
