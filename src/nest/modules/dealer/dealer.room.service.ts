/**
 * 发牌助手房间域（PRD v1.0 4.3–4.10 / 7.1.2–7.1.3 / 7.2）
 * - 房间：创建（主持人）/ 6 位房号加入（未落座）/ 带序号座位（手动落座、换座、离座）/ 版型更换
 * - 身份：派发（服务端密码学随机 + 快照）/ 本人查看 / 主持人一览
 * - 星光投注：仅押自己、多档位、2 倍返还、流局/撤回退回
 * - 结算：流局 / 选择胜利阵营结束 / 再来一局 / 解散
 * - 记录：游戏记录（列表 + 详情）/ 投注记录（列表 + 汇总）
 * - 任意写操作走进程内房间锁 + 数据库事务，保证并发安全与幂等
 */
import { HttpStatus, Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type {
  DealerAssignment,
  DealerBet,
  DealerMember,
  DealerRoom,
  DealerRound,
} from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { DealerCatalogService } from './dealer.catalog.service'
import { DealerException } from './dealer.exception'
import {
  CAMP_NAMES,
  DEALER_CODES,
  campsOfBoard,
  expandRoles,
  summarizeCamps,
  type DealerBoardSnapshot,
  type DealerCampSummary,
  type DealerRuntimeConfig,
} from './dealer.data'
import {
  asRecord,
  clampInt,
  cleanName,
  clip,
  dayKey,
  genId,
  pageArgs,
  randomRoomNo,
  shuffle,
} from './dealer.util'
import { pushRoom } from './dealer.ws'

type Tx = Prisma.TransactionClient

const ACTIVE_ROOM_STATUSES = ['waiting', 'dealt', 'settled']
const TERMINAL_ROUND_STATUSES = ['settled', 'voided']

function msOf(d: Date | null | undefined): number | null {
  return d ? d.getTime() : null
}

function campName(camp?: string | null): string {
  if (!camp) return ''
  return CAMP_NAMES[camp as keyof typeof CAMP_NAMES] || ''
}

/** 版型快照读取（兼容 storage 形态，并补齐 camps） */
function boardOfRoom(room: { boardSnapshot: unknown }): DealerBoardSnapshot {
  const raw = (room.boardSnapshot || {}) as unknown as DealerBoardSnapshot
  const roles = Array.isArray(raw.roles) ? raw.roles : []
  return {
    source: raw.source === 'local' ? 'local' : 'builtin',
    boardId: raw.boardId || null,
    gameKey: raw.gameKey || 'werewolf',
    name: raw.name || '未命名版型',
    playerCount: Math.max(6, Math.min(18, Math.floor(Number(raw.playerCount) || 12))),
    version: Math.floor(Number(raw.version) || 0),
    roles,
    camps: Array.isArray(raw.camps) && raw.camps.length ? raw.camps : summarizeCamps(roles),
    ruleDocId: raw.ruleDocId || null,
  }
}

function campsOfSnapshot(board: DealerBoardSnapshot): DealerCampSummary[] {
  return Array.isArray(board.camps) && board.camps.length ? board.camps : summarizeCamps(board.roles)
}

@Injectable()
export class DealerRoomService {
  /** 进程内房间级串行锁（单实例部署；与数据库事务配合防止并发抢座/重复派发/重复结算） */
  private locks = new Map<string, Promise<unknown>>()

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: DealerCatalogService
  ) {}

  get db() {
    return this.prisma.client
  }

  private withRoomLock<T>(roomId: string, fn: () => Promise<T>): Promise<T> {
    const key = roomId || '__dealer__'
    const prev = this.locks.get(key) || Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    this.locks.set(key, next)
    next
      .finally(() => {
        if (this.locks.get(key) === next) this.locks.delete(key)
      })
      .catch(() => undefined)
    return next
  }

  /* ======================== 基础查询 ======================== */

  private async findRoomOrThrow(roomId: string, allowClosed = false): Promise<DealerRoom> {
    const room = await this.db.dealerRoom.findUnique({ where: { id: String(roomId || '') } })
    if (!room) {
      throw new DealerException(DEALER_CODES.ROOM_NOT_FOUND, '房间不存在或已解散', HttpStatus.NOT_FOUND)
    }
    if (room.status === 'closed' && !allowClosed) {
      throw new DealerException(DEALER_CODES.ROOM_CLOSED, '房间已解散', HttpStatus.GONE)
    }
    return room
  }

  private async requireMember(roomId: string, clientKey: string): Promise<DealerMember> {
    const member = await this.db.dealerMember.findUnique({
      where: { roomId_clientKey: { roomId, clientKey } },
    })
    if (!member || member.leftAt) {
      throw new DealerException(DEALER_CODES.NOT_MEMBER, '你不在该房间中', HttpStatus.FORBIDDEN)
    }
    return member
  }

  private async requireHost(room: DealerRoom, clientKey: string): Promise<DealerMember> {
    if (room.hostClientKey !== clientKey) {
      throw new DealerException(DEALER_CODES.NOT_HOST, '仅主持人可执行该操作', HttpStatus.FORBIDDEN)
    }
    const member = await this.db.dealerMember.findUnique({
      where: { roomId_clientKey: { roomId: room.id, clientKey } },
    })
    if (!member || member.leftAt) {
      throw new DealerException(DEALER_CODES.NOT_MEMBER, '你不在该房间中', HttpStatus.FORBIDDEN)
    }
    return member
  }

  private async findProfile(clientKey: string) {
    return this.db.partyProfile.findUnique({ where: { clientKey } })
  }

  /* ---------- 房间点位（附近房间查找） ---------- */
  /** 经纬合法性一票判：缺值 / 非数值 / 越界一律视为没有点位 */
  private toLocation(latitude: unknown, longitude: unknown): { latitude: number; longitude: number } | null {
    if (latitude === undefined || latitude === null || latitude === '') return null
    if (longitude === undefined || longitude === null || longitude === '') return null
    const lat = Number(latitude)
    const lng = Number(longitude)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
    return { latitude: lat, longitude: lng }
  }

  /** 兼容嵌套 location 与平铺两种入参形态（小程序创建牌局发 payload.location） */
  private parseLocationBody(src: Record<string, unknown>): { latitude: number; longitude: number } | null {
    const nested = src.location && typeof src.location === 'object' ? (src.location as Record<string, unknown>) : null
    if (nested) {
      const loc = this.toLocation(nested.latitude, nested.longitude)
      if (loc) return loc
    }
    return this.toLocation(src.latitude, src.longitude)
  }

  /** 球面距离（米）：附近查找的半径判准 */
  private distanceMeters(
    from: { latitude: number; longitude: number },
    to: { latitude: number; longitude: number }
  ): number {
    const rad = Math.PI / 180
    const dLat = (to.latitude - from.latitude) * rad
    const dLng = (to.longitude - from.longitude) * rad
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(from.latitude * rad) * Math.cos(to.latitude * rad) * Math.sin(dLng / 2) ** 2
    return 6371000 * 2 * Math.asin(Math.sqrt(h))
  }

  /** 读取成员默认昵称：优先 party_profile，其次入参，最后默认 */
  private async resolveIdentity(clientKey: string, body: Record<string, unknown>) {
    const profile = await this.findProfile(clientKey)
    const name = cleanName(body.name || (profile && profile.name) || '', '星河旅人')
    const avatarUrl = clip((profile && profile.avatarUrl) || body.avatarUrl || '', 255)
    return { name, avatarUrl }
  }

  private async currentRoundOf(room: DealerRoom): Promise<DealerRound | null> {
    if (!room.currentRoundId) return null
    return this.db.dealerRound.findUnique({ where: { id: room.currentRoundId } })
  }

  private async activeMemberOf(clientKey: string) {
    const members = await this.db.dealerMember.findMany({
      where: { clientKey, leftAt: null },
      orderBy: { joinedAt: 'desc' },
    })
    for (const m of members) {
      const room = await this.db.dealerRoom.findUnique({ where: { id: m.roomId } })
      if (room && ACTIVE_ROOM_STATUSES.includes(room.status)) return { member: m, room }
    }
    return null
  }

  /* ======================== 星光账户操作（事务内） ======================== */

  /**
   * 在事务内调整用户星光值并写 party_star_trans 流水。
   * - delta < 0：若档案不存在或余额不足，不扣成负数（返回 null，由调用方按实际可扣重算）
   * - delta > 0：档案不存在时建档（写路径，符合「读不建档」约定）
   */
  private async adjustStarInTx(
    tx: Tx,
    clientKey: string,
    delta: number,
    source: string,
    roundId: string,
    fallbackName?: string
  ): Promise<{ balanceAfter: number; applied: number } | null> {
    if (!delta) return { balanceAfter: 0, applied: 0 }
    const profile = await tx.partyProfile.findUnique({ where: { clientKey } })
    if (!profile) {
      if (delta < 0) return null
      const created = await tx.partyProfile.create({
        data: {
          id: genId(),
          clientKey,
          name: cleanName(fallbackName || '', '星河旅人'),
          starVal: delta,
        },
      })
      await tx.partyStarTrans.create({
        data: {
          id: genId(),
          clientKey,
          amount: delta,
          balanceAfter: created.starVal,
          source,
          day: dayKey(),
          remark: clip(roundId, 40),
        },
      })
      return { balanceAfter: created.starVal, applied: delta }
    }
    const realDelta = delta < 0 ? -Math.min(Math.abs(delta), Math.max(0, profile.starVal)) : delta
    if (!realDelta) return { balanceAfter: profile.starVal, applied: 0 }
    const updated = await tx.partyProfile.update({
      where: { clientKey },
      data: { starVal: { increment: realDelta } },
    })
    await tx.partyStarTrans.create({
      data: {
        id: genId(),
        clientKey,
        amount: realDelta,
        balanceAfter: updated.starVal,
        source,
        day: dayKey(),
        remark: clip(roundId, 40),
      },
    })
    return { balanceAfter: updated.starVal, applied: realDelta }
  }

  private async writeLedgerInTx(
    tx: Tx,
    row: {
      roomId: string
      roundId: string
      memberId: string
      clientKey: string
      kind: string
      delta: number
      expected: number | null
      meta?: Record<string, unknown>
    }
  ) {
    await tx.dealerScoreLedger.create({
      data: {
        id: genId(),
        roomId: row.roomId,
        roundId: row.roundId,
        memberId: row.memberId,
        clientKey: row.clientKey,
        kind: row.kind,
        delta: row.delta,
        expected: row.expected,
        meta: (row.meta || {}) as unknown as Prisma.InputJsonValue,
        day: dayKey(),
      },
    })
  }

  /** 退回一笔 pending 投注（撤回 / 流局 / 解散通用）；terminalStatus = withdrawn | refunded */
  private async refundPendingBetInTx(
    tx: Tx,
    bet: DealerBet,
    terminalStatus: 'withdrawn' | 'refunded',
    reason: string
  ) {
    if (!bet || bet.status !== 'pending') return
    await this.adjustStarInTx(tx, bet.clientKey, bet.stake, 'dealer_bet_refund', bet.roundId)
    await tx.dealerBet.update({
      where: { id: bet.id },
      data: { status: terminalStatus, payout: bet.stake, net: 0, settledAt: new Date() },
    })
    await this.writeLedgerInTx(tx, {
      roomId: bet.roomId,
      roundId: bet.roundId,
      memberId: bet.memberId,
      clientKey: bet.clientKey,
      kind: 'bet_refund',
      delta: bet.stake,
      expected: bet.stake,
      meta: { reason, tier: bet.tier },
    })
  }

  /* ======================== 房间详情（含角色裁剪） ======================== */

  async roomDetail(roomId: string, clientKey: string) {
    const room = await this.findRoomOrThrow(roomId)
    const [members, round, config, profile] = await Promise.all([
      this.db.dealerMember.findMany({ where: { roomId: room.id, leftAt: null }, orderBy: { joinedAt: 'asc' } }),
      this.currentRoundOf(room),
      this.catalog.getRuntimeConfig(),
      this.findProfile(clientKey),
    ])
    const meMember = members.find(m => m.clientKey === clientKey) || null
    if (!meMember) {
      throw new DealerException(DEALER_CODES.NOT_MEMBER, '你不在该房间中', HttpStatus.FORBIDDEN)
    }
    const board = boardOfRoom(room)
    const bets = round
      ? await this.db.dealerBet.findMany({ where: { roundId: round.id } })
      : []
    const betByMember = new Map(bets.map(b => [b.memberId, b]))

    let assignment: DealerAssignment | null = null
    if (round && ['dealt', 'settled'].includes(round.status) && meMember.role === 'player') {
      assignment = await this.db.dealerAssignment.findUnique({
        where: { roundId_memberId: { roundId: round.id, memberId: meMember.id } },
      })
    }

    const isHost = room.hostClientKey === clientKey
    const hostMember = members.find(m => m.role === 'host') || null
    const betsEnabled = !!config.bettingEnabled && !!room.betEnabled
    const isSeated = meMember.role === 'player' && meMember.seatNo != null
    const myBet = betByMember.get(meMember.id) || null

    let betDisabledReason = ''
    if (!isSeated) betDisabledReason = meMember.role === 'host' ? '主持人不能投注' : '落座后可投注'
    else if (!betsEnabled) betDisabledReason = '投注功能暂未开启'
    else if (room.status !== 'waiting' || !round || round.status !== 'waiting') {
      betDisabledReason = '已开局，投注已关闭'
    }
    const canBet = isSeated && betsEnabled && room.status === 'waiting' && !!round && round.status === 'waiting'

    const seatMap = new Map<number, DealerMember>()
    for (const m of members) {
      if (m.seatNo != null) seatMap.set(m.seatNo, m)
    }
    const N = board.playerCount
    const seats = Array.from({ length: N }, (_, idx) => {
      const seatNo = idx + 1
      const m = seatMap.get(seatNo)
      if (!m) return { seatNo, member: null }
      const b = betByMember.get(m.id)
      return {
        seatNo,
        member: {
          memberId: m.id,
          name: m.name,
          avatarUrl: m.avatarUrl || '',
          hasBet: !!b && b.status === 'pending',
        },
      }
    })

    let settlement: Record<string, unknown> | null = null
    if (round && round.status === 'settled' && assignment) {
      const ledgers = await this.db.dealerScoreLedger.findMany({
        where: { roundId: round.id, memberId: meMember.id },
      })
      const campDelta = ledgers
        .filter(l => l.kind === 'camp_win' || l.kind === 'camp_lose')
        .reduce((s, l) => s + (Number(l.delta) || 0), 0)
      const betDelta = myBet ? myBet.net : 0
      settlement = {
        winningCamp: round.winningCamp || '',
        winningCampName: campName(round.winningCamp),
        myCamp: assignment.camp,
        myCampName: campName(assignment.camp),
        myRoleName: assignment.roleName,
        myCampDelta: campDelta,
        myBetTier: myBet ? myBet.tier : 0,
        myBetStatus: myBet ? myBet.status : '',
        myBetDelta: betDelta,
        myTotalDelta: campDelta + betDelta,
      }
    }

    return {
      room: {
        id: room.id,
        roomNo: room.roomNo,
        gameKey: room.gameKey,
        status: room.status,
        roundNo: round ? round.roundNo : room.currentRoundNo,
        hostMemberId: hostMember ? hostMember.id : '',
        hostName: hostMember ? hostMember.name : '主持人',
        board,
        betEnabled: betsEnabled,
        betTiers: config.betTiers,
        winScore: config.winScore,
        loseScore: config.loseScore,
        createdAt: room.createdAt.getTime(),
        canManageBoard: isHost && room.status === 'waiting',
      },
      me: {
        memberId: meMember.id,
        role: meMember.role,
        seatNo: meMember.seatNo != null ? meMember.seatNo : null,
        isSeated,
        name: meMember.name,
        avatarUrl: meMember.avatarUrl || '',
        starVal: profile ? profile.starVal : 0,
        frozen: myBet && myBet.status === 'pending' ? myBet.stake : 0,
        bet: myBet
          ? {
              tier: myBet.tier,
              status: myBet.status,
              stake: myBet.stake,
              payout: myBet.payout,
              net: myBet.net,
            }
          : null,
        canBet,
        betDisabledReason,
        hasIdentity: !!assignment,
        isHost,
      },
      seats,
      members: members.map(m => ({
        memberId: m.id,
        name: m.name,
        avatarUrl: m.avatarUrl || '',
        role: m.role,
        seatNo: m.seatNo != null ? m.seatNo : null,
      })),
      round: round
        ? {
            id: round.id,
            roundNo: round.roundNo,
            status: round.status,
            winningCamp: round.winningCamp || '',
            winningCampName: campName(round.winningCamp),
            dealtAt: msOf(round.dealtAt),
            settledAt: msOf(round.finishedAt),
          }
        : { id: '', roundNo: room.currentRoundNo, status: 'waiting', winningCamp: '', winningCampName: '', dealtAt: null, settledAt: null },
      settlement,
      hostBets: isHost
        ? bets.map(b => ({
            seatNo: b.seatNo,
            memberId: b.memberId,
            tier: b.tier,
            stake: b.stake,
            status: b.status,
            payout: b.payout,
            net: b.net,
          }))
        : null,
    }
  }

  async getActiveRoom(clientKey: string) {
    const active = await this.activeMemberOf(clientKey)
    if (!active) return null
    try {
      return await this.roomDetail(active.room.id, clientKey)
    } catch {
      return null
    }
  }

  /* ======================== 创建 / 加入 / 房号预检 ======================== */

  async createRoom(clientKey: string, bodyInput: unknown) {
    const body = asRecord(bodyInput)
    const config = await this.catalog.getRuntimeConfig()
    if (!config.dealerEnabled || !config.werewolfEnabled) {
      throw new DealerException(DEALER_CODES.FEATURE_OFF, '发牌助手暂未开放', HttpStatus.FORBIDDEN)
    }
    // 版型解析放在锁外（只读目录），锁内重新校验房间状态
    let board: DealerBoardSnapshot
    const wantsBoard = body.boardId || body.board_id || body.boardSnapshot || body.board_snapshot
    if (wantsBoard) {
      board = await this.catalog.resolveBoardPayload(body)
    } else {
      board = await this.catalog.getDefaultBoardSnapshot('werewolf')
    }

    const resultRoomId = await this.withRoomLock('__dealer_create__', async () => {
      const existing = await this.activeMemberOf(clientKey)
      if (existing) {
        throw new DealerException(
          DEALER_CODES.ACTIVE_ROOM_EXISTS,
          `你正在房间 ${existing.room.roomNo} 中，请先退出或解散再创建`,
          HttpStatus.CONFLICT
        )
      }
      const identity = await this.resolveIdentity(clientKey, body)
      // 房间点位：小程序创建牌局时静默上报定位（拒绝授权则不带，房间不参与附近查找）
      const location = this.parseLocationBody(body)
      const now = new Date()
      let roomNo = ''
      for (let i = 0; i < 20; i++) {
        const candidate = randomRoomNo()
        const dup = await this.db.dealerRoom.findUnique({ where: { roomNo: candidate } })
        if (!dup) {
          roomNo = candidate
          break
        }
      }
      if (!roomNo) {
        throw new DealerException(DEALER_CODES.RATE_LIMIT, '房号生成失败，请稍后重试', HttpStatus.INTERNAL_SERVER_ERROR)
      }
      const roomId = genId()
      const roundId = genId()
      const hostMemberId = genId()
      await this.db.$transaction(async tx => {
        await tx.dealerRoom.create({
          data: {
            id: roomId,
            roomNo,
            gameKey: 'werewolf',
            hostClientKey: clientKey,
            status: 'waiting',
            boardSource: board.source,
            boardId: board.boardId || null,
            boardSnapshot: board as unknown as Prisma.InputJsonValue,
            currentRoundNo: 1,
            currentRoundId: roundId,
            betEnabled: config.bettingEnabled,
            ...(location ? { latitude: location.latitude, longitude: location.longitude } : {}),
          },
        })
        await tx.dealerRound.create({
          data: {
            id: roundId,
            roomId,
            roundNo: 1,
            status: 'waiting',
          },
        })
        await tx.dealerMember.create({
          data: {
            id: hostMemberId,
            roomId,
            clientKey,
            role: 'host',
            seatNo: null,
            name: identity.name,
            avatarUrl: identity.avatarUrl,
            joinedAt: now,
          },
        })
      })
      return roomId
    })

    return this.roomDetail(resultRoomId, clientKey)
  }

  async roomByNo(roomNoRaw: string, clientKey: string) {
    const roomNo = String(roomNoRaw || '').trim()
    if (!/^\d{6}$/.test(roomNo)) {
      throw new DealerException(DEALER_CODES.ROOM_NUMBER_INVALID, '请输入 6 位数字房号')
    }
    const room = await this.db.dealerRoom.findUnique({ where: { roomNo } })
    if (!room) {
      throw new DealerException(DEALER_CODES.ROOM_NOT_FOUND, '房间不存在或已解散', HttpStatus.NOT_FOUND)
    }
    const board = boardOfRoom(room)
    const members = await this.db.dealerMember.findMany({
      where: { roomId: room.id, leftAt: null },
      select: { clientKey: true, seatNo: true, role: true },
    })
    const seatedCount = members.filter(m => m.seatNo != null).length
    const candidateCount = members.filter(m => m.role === 'player' && m.seatNo == null).length
    const config = await this.catalog.getRuntimeConfig()
    const existing = members.some(m => m.clientKey === clientKey)
    let canJoin = room.status !== 'closed'
    let reason = ''
    if (room.status === 'closed') {
      reason = '房间已解散'
    } else if (!existing) {
      if (seatedCount >= board.playerCount && candidateCount >= config.maxCandidates) {
        canJoin = false
        reason = '房间人数已满'
      }
    }
    return {
      roomId: room.id,
      roomNo: room.roomNo,
      gameKey: room.gameKey,
      roomStatus: room.status, // 注意：顶层不可叫 status（ResponseInterceptor 以 'status' in value 判定已包装）
      boardName: board.name,
      playerCount: board.playerCount,
      seatedCount,
      canJoin,
      reason,
    }
  }

  /* ======================== 附近牌局（查找身边可加入的房） ======================== */

  async nearby(query: Record<string, unknown>, clientKey: string) {
    const me = this.toLocation(query && query.latitude, query && query.longitude)
    // 缺/坏定位：显式报错，由小程序提示重新定位（不伪装成「附近没有房」）
    if (!me) {
      throw new DealerException(DEALER_CODES.LOCATION_INVALID, '定位信息无效，请重新获取定位', HttpStatus.BAD_REQUEST)
    }
    const radius = clampInt(query && query.radius, 10, 1000, 50)
    const config = await this.catalog.getRuntimeConfig()
    // 定时任务会清理空闲/超龄房间；这里只扫仍可能存活的带点位房间
    const candidates = await this.db.dealerRoom.findMany({
      where: {
        status: { in: ACTIVE_ROOM_STATUSES },
        latitude: { not: null },
        longitude: { not: null },
        createdAt: { gte: new Date(Date.now() - config.roomMaxAgeHours * 3600 * 1000) },
      },
      take: 200,
      orderBy: { createdAt: 'desc' },
    })

    const withDistance = candidates
      .map(room => ({
        room,
        distanceM: Math.max(
          1,
          Math.round(
            this.distanceMeters(me, {
              latitude: room.latitude as number,
              longitude: room.longitude as number,
            })
          )
        ),
      }))
      .filter(x => x.distanceM <= radius)
      .sort((a, b) => a.distanceM - b.distanceM)
    if (!withDistance.length) return { list: [] }

    // 批取成员：满员（座位与候补都满）的局即使搜到也进不去，直接剔除
    const members = await this.db.dealerMember.findMany({
      where: { roomId: { in: withDistance.map(x => x.room.id) }, leftAt: null },
    })
    const byRoom = new Map<string, DealerMember[]>()
    for (const m of members) {
      const list = byRoom.get(m.roomId) || []
      list.push(m)
      byRoom.set(m.roomId, list)
    }

    const list: Array<Record<string, unknown>> = []
    for (const x of withDistance) {
      if (list.length >= 20) break
      const roomMembers = byRoom.get(x.room.id) || []
      const board = boardOfRoom(x.room)
      const seatedCount = roomMembers.filter(m => m.seatNo != null).length
      const candidateCount = roomMembers.filter(m => m.role === 'player' && m.seatNo == null).length
      // 自己已在其中的房（含自己开的局）不属于「附近可加入的牌局」
      if (roomMembers.some(m => m.clientKey === clientKey)) continue
      if (seatedCount >= board.playerCount && candidateCount >= config.maxCandidates) continue
      const host = roomMembers.find(m => m.role === 'host')
      list.push({
        roomId: x.room.id,
        roomNo: x.room.roomNo,
        gameKey: x.room.gameKey,
        roomStatus: x.room.status, // 注意：房间状态不叫 status，避免与外壳语义混淆
        boardName: board.name,
        playerCount: board.playerCount,
        seatedCount,
        candidateCount,
        hostName: host ? host.name : '主持人',
        distanceM: x.distanceM,
      })
    }
    return { list }
  }

  async joinRoom(roomIdRaw: string, clientKey: string, bodyInput: unknown) {
    const body = asRecord(bodyInput)
    const roomId = String(roomIdRaw || '')
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      const config = await this.catalog.getRuntimeConfig()
      const board = boardOfRoom(room)
      const existing = await this.db.dealerMember.findUnique({
        where: { roomId_clientKey: { roomId: room.id, clientKey } },
      })
      const identity = await this.resolveIdentity(clientKey, body)

      if (existing && !existing.leftAt) {
        if (existing.name !== identity.name || existing.avatarUrl !== identity.avatarUrl) {
          await this.db.dealerMember.update({
            where: { id: existing.id },
            data: { name: identity.name, avatarUrl: identity.avatarUrl },
          })
        }
        return this.roomDetail(room.id, clientKey)
      }

      const activeMembers = await this.db.dealerMember.findMany({
        where: { roomId: room.id, leftAt: null },
        select: { role: true, seatNo: true },
      })
      const seatedCount = activeMembers.filter(m => m.seatNo != null).length
      const candidateCount = activeMembers.filter(m => m.role === 'player' && m.seatNo == null).length
      if (seatedCount >= board.playerCount && candidateCount >= config.maxCandidates) {
        throw new DealerException(DEALER_CODES.ROOM_FULL, '房间人数已满', HttpStatus.CONFLICT)
      }

      let memberId = ''
      if (existing) {
        // 曾退出/被清理的成员重新加入：座位已释放，回到未落座
        await this.db.dealerMember.update({
          where: { id: existing.id },
          data: {
            role: 'player',
            seatNo: null,
            name: identity.name,
            avatarUrl: identity.avatarUrl,
            leftAt: null,
            joinedAt: new Date(),
          },
        })
        memberId = existing.id
      } else {
        memberId = genId()
        await this.db.dealerMember.create({
          data: {
            id: memberId,
            roomId: room.id,
            clientKey,
            role: 'player',
            seatNo: null,
            name: identity.name,
            avatarUrl: identity.avatarUrl,
          },
        })
      }
      const detail = await this.roomDetail(room.id, clientKey)
      pushRoom(room.id, 'member.joined', {
        memberId,
        name: identity.name,
        avatarUrl: identity.avatarUrl,
        role: 'player',
        seatNo: null,
      })
      return detail
    })
  }

  /* ======================== 座位 ======================== */

  async claimSeat(roomIdRaw: string, clientKey: string, seatNoRaw: unknown) {
    const roomId = String(roomIdRaw || '')
    const seatNo = Math.floor(Number(seatNoRaw))
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      const board = boardOfRoom(room)
      if (!Number.isFinite(seatNo) || seatNo < 1 || seatNo > board.playerCount) {
        throw new DealerException(DEALER_CODES.SEAT_INVALID, `座位号需在 1-${board.playerCount} 之间`)
      }
      if (room.status !== 'waiting') {
        throw new DealerException(DEALER_CODES.SEAT_LOCKED, '已发牌，座位已锁定')
      }
      const member = await this.requireMember(room.id, clientKey)
      if (member.role === 'host') {
        throw new DealerException(DEALER_CODES.HOST_CANNOT_SEAT, '主持人不能落座', HttpStatus.FORBIDDEN)
      }
      if (member.seatNo === seatNo) return this.roomDetail(room.id, clientKey)

      const oldSeatNo = member.seatNo
      let moved = false
      try {
        await this.db.$transaction(async tx => {
          const occupied = await tx.dealerMember.findFirst({
            where: { roomId: room.id, seatNo, leftAt: null, id: { not: member.id } },
            select: { id: true },
          })
          if (occupied) {
            throw new DealerException(DEALER_CODES.SEAT_TAKEN, `该座位已有星友，请选择空位`, HttpStatus.CONFLICT)
          }
          await tx.dealerMember.update({ where: { id: member.id }, data: { seatNo } })
        })
        moved = true
      } catch (err) {
        if (err instanceof DealerException) throw err
        // 唯一索引兜底（多实例并发）
        if (err && typeof err === 'object' && (err as { code?: string }).code === 'P2002') {
          throw new DealerException(DEALER_CODES.SEAT_TAKEN, '该座位已有星友，请选择空位', HttpStatus.CONFLICT)
        }
        throw err
      }
      if (moved) {
        if (oldSeatNo != null) {
          pushRoom(room.id, 'seat.updated', { seatNo: oldSeatNo, member: null })
        }
        pushRoom(room.id, 'seat.updated', {
          seatNo,
          member: {
            memberId: member.id,
            name: member.name,
            avatarUrl: member.avatarUrl || '',
            hasBet: false,
          },
        })
      }
      return this.roomDetail(room.id, clientKey)
    })
  }

  async leaveSeat(roomIdRaw: string, clientKey: string) {
    const roomId = String(roomIdRaw || '')
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      if (room.status !== 'waiting') {
        throw new DealerException(DEALER_CODES.ROUND_LOCKED, '本局进行中，无法离开座位')
      }
      const member = await this.requireMember(room.id, clientKey)
      if (member.role === 'host') {
        throw new DealerException(DEALER_CODES.HOST_CANNOT_SEAT, '主持人不在座位上')
      }
      if (member.seatNo == null) return this.roomDetail(room.id, clientKey)
      const seatNo = member.seatNo
      const round = await this.currentRoundOf(room)
      let refunded = false
      await this.db.$transaction(async tx => {
        if (round) {
          const bet = await tx.dealerBet.findUnique({
            where: { roundId_memberId: { roundId: round.id, memberId: member.id } },
          })
          if (bet && bet.status === 'pending') {
            await this.refundPendingBetInTx(tx, bet, 'withdrawn', 'leave_seat')
            refunded = true
          }
        }
        await tx.dealerMember.update({ where: { id: member.id }, data: { seatNo: null } })
      })
      pushRoom(room.id, 'seat.updated', { seatNo, member: null })
      if (refunded) pushRoom(room.id, 'bet.updated', { seatNo, memberId: member.id, hasBet: false })
      return this.roomDetail(room.id, clientKey)
    })
  }

  async leaveRoom(roomIdRaw: string, clientKey: string) {
    const roomId = String(roomIdRaw || '')
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      const member = await this.requireMember(room.id, clientKey)
      if (member.role === 'host') {
        throw new DealerException(DEALER_CODES.NOT_HOST, '主持人不能退出房间，请使用解散房间', HttpStatus.FORBIDDEN)
      }
      if (room.status === 'dealt') {
        throw new DealerException(
          DEALER_CODES.ROUND_LOCKED,
          '本局进行中，退出页面后将保留你的座位与身份，可凭房号重新进入'
        )
      }
      const seatNo = member.seatNo
      const round = await this.currentRoundOf(room)
      let refunded = false
      await this.db.$transaction(async tx => {
        if (round && room.status === 'waiting') {
          const bet = await tx.dealerBet.findUnique({
            where: { roundId_memberId: { roundId: round.id, memberId: member.id } },
          })
          if (bet && bet.status === 'pending') {
            await this.refundPendingBetInTx(tx, bet, 'withdrawn', 'leave_room')
            refunded = true
          }
        }
        await tx.dealerMember.update({
          where: { id: member.id },
          data: { seatNo: null, leftAt: new Date() },
        })
      })
      pushRoom(room.id, 'member.left', { memberId: member.id, seatNo })
      if (refunded && seatNo != null) {
        pushRoom(room.id, 'bet.updated', { seatNo, memberId: member.id, hasBet: false })
      }
      return { ok: true }
    })
  }

  /* ======================== 版型更换 ======================== */

  async updateBoard(roomIdRaw: string, clientKey: string, bodyInput: unknown) {
    const roomId = String(roomIdRaw || '')
    const snapshot = await this.catalog.resolveBoardPayload(bodyInput)
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      await this.requireHost(room, clientKey)
      if (room.status !== 'waiting') {
        throw new DealerException(DEALER_CODES.BOARD_LOCKED, '已发牌，不可更换版型；请先流局或结束对局')
      }
      const occupied = await this.db.dealerMember.findMany({
        where: { roomId: room.id, leftAt: null, seatNo: { not: null } },
        select: { seatNo: true },
      })
      const overflow = occupied
        .map(m => Number(m.seatNo))
        .filter(n => n > snapshot.playerCount)
        .sort((a, b) => a - b)
      if (overflow.length) {
        throw new DealerException(
          DEALER_CODES.BOARD_CHANGE_BLOCKED,
          `${overflow.slice(0, 3).join('、')} 号等 ${overflow.length} 位星友当前座位超出新版型人数，请先请对方换到空位或退出后再更换`,
          HttpStatus.CONFLICT
        )
      }
      await this.db.dealerRoom.update({
        where: { id: room.id },
        data: {
          boardSource: snapshot.source,
          boardId: snapshot.boardId || null,
          boardSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        },
      })
      pushRoom(room.id, 'board.changed', { board: snapshot, seatCount: snapshot.playerCount })
      return this.roomDetail(room.id, clientKey)
    })
  }

  /* ======================== 派发身份 / 查看身份 ======================== */

  async deal(roomIdRaw: string, clientKey: string) {
    const roomId = String(roomIdRaw || '')
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      await this.requireHost(room, clientKey)
      if (room.status === 'dealt') {
        throw new DealerException(DEALER_CODES.ALREADY_DEALT, '本局已派发，请勿重复操作')
      }
      if (room.status === 'settled') {
        throw new DealerException(DEALER_CODES.ROUND_SETTLED, '本局已结算，请开启下一局')
      }
      if (room.status !== 'waiting') {
        throw new DealerException(DEALER_CODES.NOT_DEALT, '当前无法派发身份')
      }
      const round = await this.currentRoundOf(room)
      if (!round || round.status !== 'waiting') {
        throw new DealerException(DEALER_CODES.ALREADY_DEALT, '本局已派发，请勿重复操作')
      }
      const board = boardOfRoom(room)
      const N = board.playerCount
      const seated = await this.db.dealerMember.findMany({
        where: { roomId: room.id, leftAt: null, role: 'player', seatNo: { not: null } },
        orderBy: { seatNo: 'asc' },
      })
      const seatSet = new Set(seated.map(m => Number(m.seatNo)))
      let complete = seated.length === N
      if (complete) {
        for (let i = 1; i <= N; i++) {
          if (!seatSet.has(i)) {
            complete = false
            break
          }
        }
      }
      if (!complete) {
        throw new DealerException(
          DEALER_CODES.SEATS_INCOMPLETE,
          `还有 ${Math.max(0, N - seated.length)} 个座位未入座，无法派发身份`
        )
      }
      const roleCards = expandRoles(board.roles as unknown as Array<Record<string, unknown>>)
      if (roleCards.length !== N) {
        throw new DealerException(DEALER_CODES.BOARD_INVALID, '版型身份数量与人数不一致，无法派发')
      }
      const shuffled = shuffle(roleCards)
      const now = new Date()
      const assignments = seated.map((m, idx) => {
        const role = shuffled[idx]
        return {
          id: genId(),
          roundId: round.id,
          roomId: room.id,
          seatNo: Number(m.seatNo),
          memberId: m.id,
          clientKey: m.clientKey,
          roleKey: String(role.roleKey || `role_${idx}`).slice(0, 48),
          roleName: String(role.name || '未知身份').slice(0, 32),
          camp: String(role.camp || 'other').slice(0, 16),
          category: String(role.category || 'other').slice(0, 16),
          skillDesc: clip(role.skillDesc || '', 255),
          icon: clip(role.icon || '🎭', 16),
          isCustom: !!role.isCustom,
        }
      })
      try {
        await this.db.$transaction(async tx => {
          const taken = await tx.dealerRound.updateMany({
            where: { id: round.id, status: 'waiting' },
            data: {
              status: 'dealt',
              dealtAt: now,
              boardSnapshot: board as unknown as Prisma.InputJsonValue,
            },
          })
          if (taken.count !== 1) {
            throw new DealerException(DEALER_CODES.ALREADY_DEALT, '本局已派发，请勿重复操作')
          }
          const roomTaken = await tx.dealerRoom.updateMany({
            where: { id: room.id, status: 'waiting' },
            data: { status: 'dealt' },
          })
          if (roomTaken.count !== 1) {
            throw new DealerException(DEALER_CODES.ALREADY_DEALT, '本局已派发，请勿重复操作')
          }
          await tx.dealerAssignment.createMany({ data: assignments })
        })
      } catch (err) {
        if (err instanceof DealerException) throw err
        if (err && typeof err === 'object' && (err as { code?: string }).code === 'P2002') {
          throw new DealerException(DEALER_CODES.ALREADY_DEALT, '本局已派发，请勿重复操作')
        }
        throw err
      }
      const betCount = await this.db.dealerBet.count({
        where: { roundId: round.id, status: 'pending' },
      })
      pushRoom(room.id, 'round.dealt', {
        roundNo: round.roundNo,
        roundId: round.id,
        dealtAt: now.getTime(),
        betCount,
      })
      return this.roomDetail(room.id, clientKey)
    })
  }

  async getIdentity(roomIdRaw: string, clientKey: string) {
    const room = await this.findRoomOrThrow(String(roomIdRaw || ''))
    const member = await this.requireMember(room.id, clientKey)
    if (member.role === 'host' || member.seatNo == null) {
      throw new DealerException(DEALER_CODES.NOT_SEATED, member.role === 'host' ? '主持人没有身份牌' : '请先落座', HttpStatus.FORBIDDEN)
    }
    const round = await this.currentRoundOf(room)
    if (!round || !['dealt', 'settled'].includes(round.status)) {
      throw new DealerException(DEALER_CODES.IDENTITY_UNAVAILABLE, '当前没有可查看的身份')
    }
    const assignment = await this.db.dealerAssignment.findUnique({
      where: { roundId_memberId: { roundId: round.id, memberId: member.id } },
    })
    if (!assignment) {
      throw new DealerException(DEALER_CODES.IDENTITY_UNAVAILABLE, '本局你未入座，没有身份牌')
    }
    const config = await this.catalog.getRuntimeConfig()
    let wolfTeammates: Array<{ seatNo: number; name: string }> = []
    if (config.wolfKnowEachOther && assignment.camp === 'wolf') {
      const mates = await this.db.dealerAssignment.findMany({
        where: { roundId: round.id, camp: 'wolf', memberId: { not: member.id } },
        orderBy: { seatNo: 'asc' },
      })
      if (mates.length) {
        const mateMembers = await this.db.dealerMember.findMany({
          where: { id: { in: mates.map(m => m.memberId) } },
          select: { id: true, name: true },
        })
        const nameMap = new Map(mateMembers.map(m => [m.id, m.name]))
        wolfTeammates = mates.map(m => ({ seatNo: m.seatNo, name: nameMap.get(m.memberId) || '星友' }))
      }
    }
    return {
      roundNo: round.roundNo,
      roundStatus: round.status,
      seatNo: assignment.seatNo,
      role: {
        roleKey: assignment.roleKey,
        name: assignment.roleName,
        camp: assignment.camp,
        campName: campName(assignment.camp),
        category: assignment.category,
        skillDesc: assignment.skillDesc || '',
        icon: assignment.icon || '🎭',
        isCustom: !!assignment.isCustom,
      },
      wolfTeammates,
    }
  }

  async getAssignments(roomIdRaw: string, clientKey: string) {
    const room = await this.findRoomOrThrow(String(roomIdRaw || ''))
    await this.requireHost(room, clientKey)
    const round = await this.currentRoundOf(room)
    if (!round || !['dealt', 'settled'].includes(round.status)) {
      throw new DealerException(DEALER_CODES.IDENTITY_UNAVAILABLE, '本局尚未派发身份')
    }
    const rows = await this.db.dealerAssignment.findMany({
      where: { roundId: round.id },
      orderBy: { seatNo: 'asc' },
    })
    const members = await this.db.dealerMember.findMany({
      where: { roomId: room.id },
      select: { id: true, name: true, avatarUrl: true },
    })
    const map = new Map(members.map(m => [m.id, m]))
    return {
      roundNo: round.roundNo,
      roundStatus: round.status,
      assignments: rows.map(a => {
        const m = map.get(a.memberId)
        return {
          seatNo: a.seatNo,
          memberId: a.memberId,
          name: m ? m.name : '星友',
          avatarUrl: m ? m.avatarUrl || '' : '',
          role: {
            roleKey: a.roleKey,
            name: a.roleName,
            camp: a.camp,
            campName: campName(a.camp),
            category: a.category,
            skillDesc: a.skillDesc || '',
            icon: a.icon || '🎭',
            isCustom: !!a.isCustom,
          },
        }
      }),
    }
  }

  /* ======================== 星光投注 ======================== */

  async placeBet(roomIdRaw: string, clientKey: string, tierRaw: unknown) {
    const roomId = String(roomIdRaw || '')
    const tier = Math.floor(Number(tierRaw))
    const config = await this.catalog.getRuntimeConfig()
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      const member = await this.requireMember(room.id, clientKey)
      if (member.role === 'host' || member.seatNo == null) {
        throw new DealerException(DEALER_CODES.BET_NOT_SEATED, '仅落座玩家可投注', HttpStatus.FORBIDDEN)
      }
      if (room.status !== 'waiting') {
        throw new DealerException(DEALER_CODES.BET_CLOSED, '已开局，投注已关闭')
      }
      if (!config.bettingEnabled || !room.betEnabled) {
        throw new DealerException(DEALER_CODES.BET_CLOSED, '投注功能暂未开启')
      }
      const round = await this.currentRoundOf(room)
      if (!round || round.status !== 'waiting') {
        throw new DealerException(DEALER_CODES.BET_CLOSED, '已开局，投注已关闭')
      }
      if (!Number.isFinite(tier) || !config.betTiers.includes(tier)) {
        throw new DealerException(DEALER_CODES.BET_INVALID_TIER, '投注档位不合法')
      }
      const today = dayKey()
      const memberName = member.name
      await this.db.$transaction(async tx => {
        const existing = await tx.dealerBet.findUnique({
          where: { roundId_memberId: { roundId: round.id, memberId: member.id } },
        })
        if (existing && existing.status === 'withdrawn') {
          throw new DealerException(DEALER_CODES.BET_WITHDRAWN, '已撤回投注，本局不可再次投注')
        }
        if (existing && existing.status !== 'pending') {
          throw new DealerException(DEALER_CODES.BET_CLOSED, '本局投注已结算')
        }
        const todayBets = await tx.dealerBet.findMany({
          where: { clientKey, betDay: today, status: { not: 'withdrawn' } },
          select: { id: true, stake: true },
        })
        const otherStake = todayBets
          .filter(b => !existing || b.id !== existing.id)
          .reduce((s, b) => s + b.stake, 0)
        if (otherStake + tier > config.dailyStakeCap) {
          throw new DealerException(
            DEALER_CODES.BET_LIMIT,
            `超出每日投注上限（${config.dailyStakeCap} 星光）`
          )
        }
        const profile = await tx.partyProfile.findUnique({ where: { clientKey } })
        const starVal = profile ? profile.starVal : 0
        if (!existing) {
          if (starVal < tier) {
            throw new DealerException(DEALER_CODES.BET_INSUFFICIENT, '可用星光不足')
          }
          await this.adjustStarInTx(tx, clientKey, -tier, 'dealer_bet_freeze', round.id, memberName)
          await tx.dealerBet.create({
            data: {
              id: genId(),
              roomId: room.id,
              roundId: round.id,
              memberId: member.id,
              clientKey,
              seatNo: Number(member.seatNo),
              tier,
              stake: tier,
              status: 'pending',
              payout: 0,
              net: 0,
              betDay: today,
            },
          })
          return
        }
        const diff = tier - existing.stake
        if (diff > 0) {
          if (starVal < diff) {
            throw new DealerException(DEALER_CODES.BET_INSUFFICIENT, `升级档位还需 ${diff} 星光，当前可用星光不足`)
          }
          await this.adjustStarInTx(tx, clientKey, -diff, 'dealer_bet_freeze', round.id, memberName)
        } else if (diff < 0) {
          await this.adjustStarInTx(tx, clientKey, -diff, 'dealer_bet_adjust', round.id, memberName)
        }
        await tx.dealerBet.update({
          where: { id: existing.id },
          data: { tier, stake: tier, seatNo: Number(member.seatNo) },
        })
      })
      const hasBet = true
      pushRoom(room.id, 'bet.updated', {
        seatNo: Number(member.seatNo),
        memberId: member.id,
        hasBet,
      })
      return this.roomDetail(room.id, clientKey)
    })
  }

  async withdrawBet(roomIdRaw: string, clientKey: string) {
    const roomId = String(roomIdRaw || '')
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      const member = await this.requireMember(room.id, clientKey)
      if (member.role === 'host' || member.seatNo == null) {
        throw new DealerException(DEALER_CODES.BET_NOT_SEATED, '仅落座玩家可投注', HttpStatus.FORBIDDEN)
      }
      const round = await this.currentRoundOf(room)
      if (room.status !== 'waiting' || !round || round.status !== 'waiting') {
        throw new DealerException(DEALER_CODES.BET_CLOSED, '已开局，投注已关闭')
      }
      let changed = false
      await this.db.$transaction(async tx => {
        const bet = await tx.dealerBet.findUnique({
          where: { roundId_memberId: { roundId: round.id, memberId: member.id } },
        })
        if (!bet) {
          throw new DealerException(DEALER_CODES.BET_CLOSED, '当前没有可撤回的投注')
        }
        if (bet.status === 'pending') {
          await this.refundPendingBetInTx(tx, bet, 'withdrawn', 'withdraw')
          changed = true
        } else if (bet.status !== 'withdrawn') {
          throw new DealerException(DEALER_CODES.BET_CLOSED, '本局投注已结算，无法撤回')
        }
      })
      if (changed) {
        pushRoom(room.id, 'bet.updated', {
          seatNo: Number(member.seatNo),
          memberId: member.id,
          hasBet: false,
        })
      }
      return this.roomDetail(room.id, clientKey)
    })
  }

  /* ======================== 流局 / 结束对局 / 再来一局 / 解散 ======================== */

  async voidRound(roomIdRaw: string, clientKey: string) {
    const roomId = String(roomIdRaw || '')
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      await this.requireHost(room, clientKey)
      if (room.status === 'settled') {
        throw new DealerException(DEALER_CODES.ROUND_SETTLED, '本局已结算，无法流局')
      }
      if (room.status !== 'dealt') {
        throw new DealerException(DEALER_CODES.NOT_DEALT, '本局尚未派发身份，无需流局')
      }
      const round = await this.currentRoundOf(room)
      if (!round || round.status !== 'dealt') {
        throw new DealerException(DEALER_CODES.NOT_DEALT, '本局尚未派发身份，无需流局')
      }
      const now = new Date()
      const nextRoundId = genId()
      await this.db.$transaction(async tx => {
        const taken = await tx.dealerRound.updateMany({
          where: { id: round.id, status: 'dealt' },
          data: {
            status: 'voided',
            finishedAt: now,
            settledByClientKey: clientKey,
            winningCamp: null,
          },
        })
        if (taken.count !== 1) {
          throw new DealerException(DEALER_CODES.NOT_DEALT, '本局已结束，请刷新后重试')
        }
        const bets = await tx.dealerBet.findMany({
          where: { roundId: round.id, status: 'pending' },
        })
        for (const bet of bets) {
          await this.refundPendingBetInTx(tx, bet, 'refunded', 'void')
        }
        await tx.dealerRound.create({
          data: {
            id: nextRoundId,
            roomId: room.id,
            roundNo: round.roundNo + 1,
            status: 'waiting',
          },
        })
        await tx.dealerRoom.update({
          where: { id: room.id },
          data: {
            status: 'waiting',
            currentRoundNo: round.roundNo + 1,
            currentRoundId: nextRoundId,
            closedAt: null,
          },
        })
      })
      pushRoom(room.id, 'round.voided', {
        roundNo: round.roundNo,
        roundId: round.id,
        voidedAt: now.getTime(),
      })
      pushRoom(room.id, 'round.next', {
        roundNo: round.roundNo + 1,
        roundId: nextRoundId,
        status: 'waiting',
      })
      return this.roomDetail(room.id, clientKey)
    })
  }

  async finishRound(roomIdRaw: string, clientKey: string, winningCampRaw: unknown) {
    const roomId = String(roomIdRaw || '')
    const config = await this.catalog.getRuntimeConfig()
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      await this.requireHost(room, clientKey)
      if (room.status === 'settled') {
        // 幂等：重复提交已结算请求，直接回显当前结算状态
        return this.roomDetail(room.id, clientKey)
      }
      if (room.status !== 'dealt') {
        throw new DealerException(DEALER_CODES.NOT_DEALT, '本局尚未派发身份，无法结算')
      }
      const round = await this.currentRoundOf(room)
      if (!round || round.status !== 'dealt') {
        throw new DealerException(DEALER_CODES.NOT_DEALT, '本局尚未派发身份，无法结算')
      }
      const board = boardOfRoom({
        boardSnapshot: (round.boardSnapshot || room.boardSnapshot) as unknown,
      })
      const camps = campsOfBoard(board)
      const campKeys = camps.map(c => c.camp)
      const winningCamp = String(winningCampRaw || '')
      if (!campKeys.includes(winningCamp as DealerCampSummary['camp'])) {
        throw new DealerException(DEALER_CODES.INVALID_CAMP, '请选择本局版型中的有效阵营')
      }
      const assignments = await this.db.dealerAssignment.findMany({
        where: { roundId: round.id },
        orderBy: { seatNo: 'asc' },
      })
      if (!assignments.length) {
        throw new DealerException(DEALER_CODES.NOT_DEALT, '本局尚未派发身份，无法结算')
      }
      const members = await this.db.dealerMember.findMany({
        where: { roomId: room.id },
        select: { id: true, name: true },
      })
      const nameMap = new Map(members.map(m => [m.id, m.name]))
      const today = dayKey()
      const now = new Date()
      let settled = false
      await this.db.$transaction(async tx => {
        const taken = await tx.dealerRound.updateMany({
          where: { id: round.id, status: 'dealt' },
          data: {
            status: 'settled',
            winningCamp,
            finishedAt: now,
            settledByClientKey: clientKey,
          },
        })
        if (taken.count !== 1) return // 其他请求已结算（幂等）
        const roomTaken = await tx.dealerRoom.updateMany({
          where: { id: room.id, status: 'dealt' },
          data: { status: 'settled' },
        })
        if (roomTaken.count !== 1) {
          throw new DealerException(DEALER_CODES.NOT_DEALT, '房间状态已变化，请刷新后重试')
        }

        const clientKeys = Array.from(new Set(assignments.map(a => a.clientKey)))
        // 当日已用阵营加减分（读 score ledger 计算日上限）
        const todayLedgers = await tx.dealerScoreLedger.findMany({
          where: {
            clientKey: { in: clientKeys },
            day: today,
            kind: { in: ['camp_win', 'camp_lose'] },
          },
          select: { clientKey: true, kind: true, delta: true },
        })
        const plusUsed = new Map<string, number>()
        const minusUsed = new Map<string, number>()
        for (const l of todayLedgers) {
          if (l.kind === 'camp_win') {
            plusUsed.set(l.clientKey, (plusUsed.get(l.clientKey) || 0) + Math.max(0, l.delta))
          } else if (l.kind === 'camp_lose') {
            minusUsed.set(l.clientKey, (minusUsed.get(l.clientKey) || 0) + Math.abs(Math.min(0, l.delta)))
          }
        }
        const bets = await tx.dealerBet.findMany({ where: { roundId: round.id } })
        const betMap = new Map(bets.map(b => [b.memberId, b]))

        for (const a of assignments) {
          const isWinner = a.camp === winningCamp
          const fallbackName = nameMap.get(a.memberId) || '星河旅人'
          if (isWinner) {
            const used = plusUsed.get(a.clientKey) || 0
            const remain = Math.max(0, config.dailyPlusCap - used)
            const actual = Math.min(config.winScore, remain)
            if (actual > 0) {
              await this.adjustStarInTx(tx, a.clientKey, actual, 'dealer_win', round.id, fallbackName)
            }
            await this.writeLedgerInTx(tx, {
              roomId: room.id,
              roundId: round.id,
              memberId: a.memberId,
              clientKey: a.clientKey,
              kind: 'camp_win',
              delta: actual,
              expected: config.winScore,
              meta: { winningCamp, dailyCapped: actual < config.winScore, role: a.roleName },
            })
          } else {
            const used = minusUsed.get(a.clientKey) || 0
            const remain = Math.max(0, config.dailyMinusCap - used)
            const profile = await tx.partyProfile.findUnique({ where: { clientKey: a.clientKey } })
            const balance = profile ? profile.starVal : 0
            const wanted = config.loseScore
            const actualDeduct = Math.min(wanted, remain, balance)
            if (actualDeduct > 0) {
              await this.adjustStarInTx(tx, a.clientKey, -actualDeduct, 'dealer_lose', round.id, fallbackName)
            }
            await this.writeLedgerInTx(tx, {
              roomId: room.id,
              roundId: round.id,
              memberId: a.memberId,
              clientKey: a.clientKey,
              kind: 'camp_lose',
              delta: -actualDeduct,
              expected: -wanted,
              meta: {
                winningCamp,
                dailyCapped: actualDeduct < wanted && remain < wanted,
                balanceFloor: actualDeduct < wanted && balance < wanted,
                role: a.roleName,
              },
            })
          }
          // 投注结算
          const bet = betMap.get(a.memberId)
          if (bet && bet.status === 'pending') {
            if (isWinner) {
              const payout = bet.stake * config.betMultiplier
              await this.adjustStarInTx(tx, a.clientKey, payout, 'dealer_bet_win', round.id, fallbackName)
              await tx.dealerBet.update({
                where: { id: bet.id },
                data: { status: 'won', payout, net: payout - bet.stake, settledAt: now },
              })
              await this.writeLedgerInTx(tx, {
                roomId: room.id,
                roundId: round.id,
                memberId: a.memberId,
                clientKey: a.clientKey,
                kind: 'bet_win',
                delta: payout,
                expected: payout,
                meta: { stake: bet.stake, tier: bet.tier, winningCamp },
              })
            } else {
              await tx.dealerBet.update({
                where: { id: bet.id },
                data: { status: 'lost', payout: 0, net: -bet.stake, settledAt: now },
              })
              await this.writeLedgerInTx(tx, {
                roomId: room.id,
                roundId: round.id,
                memberId: a.memberId,
                clientKey: a.clientKey,
                kind: 'bet_lose',
                delta: 0,
                expected: -bet.stake,
                meta: { stake: bet.stake, tier: bet.tier, winningCamp, note: 'frozen_at_bet' },
              })
            }
          }
        }
        settled = true
      })
      if (settled) {
        pushRoom(room.id, 'round.settled', {
          roundNo: round.roundNo,
          roundId: round.id,
          winningCamp,
          winningCampName: campName(winningCamp),
          settledAt: now.getTime(),
        })
      }
      return this.roomDetail(room.id, clientKey)
    })
  }

  async nextRound(roomIdRaw: string, clientKey: string) {
    const roomId = String(roomIdRaw || '')
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId)
      await this.requireHost(room, clientKey)
      if (room.status === 'dealt') {
        throw new DealerException(DEALER_CODES.ROUND_LOCKED, '本局进行中，请先流局或结束对局')
      }
      if (room.status !== 'settled') {
        throw new DealerException(DEALER_CODES.ROUND_LOCKED, '当前已在准备阶段，无需开启下一局')
      }
      const round = await this.currentRoundOf(room)
      const nextNo = (round ? round.roundNo : room.currentRoundNo) + 1
      const nextId = genId()
      await this.db.$transaction(async tx => {
        await tx.dealerRound.create({
          data: { id: nextId, roomId: room.id, roundNo: nextNo, status: 'waiting' },
        })
        await tx.dealerRoom.updateMany({
          where: { id: room.id, status: 'settled' },
          data: { status: 'waiting', currentRoundNo: nextNo, currentRoundId: nextId },
        })
      })
      pushRoom(room.id, 'round.next', { roundNo: nextNo, roundId: nextId, status: 'waiting' })
      return this.roomDetail(room.id, clientKey)
    })
  }

  async dissolveRoom(roomIdRaw: string, clientKey: string) {
    const roomId = String(roomIdRaw || '')
    return this.withRoomLock(roomId, async () => {
      const room = await this.findRoomOrThrow(roomId, true)
      await this.requireHost(room, clientKey)
      if (room.status === 'closed') return { ok: true }
      if (room.status === 'dealt') {
        throw new DealerException(DEALER_CODES.ROUND_LOCKED, '本局进行中，请先流局或结束对局后再解散')
      }
      const round = await this.currentRoundOf(room)
      await this.db.$transaction(async tx => {
        if (round && room.status === 'waiting') {
          const bets = await tx.dealerBet.findMany({
            where: { roundId: round.id, status: 'pending' },
          })
          for (const bet of bets) {
            await this.refundPendingBetInTx(tx, bet, 'refunded', 'dissolve')
          }
        }
        await tx.dealerRoom.update({
          where: { id: room.id },
          data: { status: 'closed', closedAt: new Date() },
        })
      })
      pushRoom(room.id, 'room.closed', { reason: 'dissolved' })
      return { ok: true }
    })
  }

  /* ======================== 游戏记录 ======================== */

  async listRecords(clientKey: string, query: Record<string, unknown> = {}) {
    const { page, pageSize, skip, take } = pageArgs(query)
    const gameKey = String(query.game || query.gameKey || 'werewolf')
    const hostRooms = await this.db.dealerRoom.findMany({
      where: { hostClientKey: clientKey, gameKey },
      select: { id: true },
    })
    const myAssignments = await this.db.dealerAssignment.findMany({
      where: { clientKey },
      select: { roundId: true },
    })
    const hostRoomIds = hostRooms.map(r => r.id)
    const assignedRoundIds = Array.from(new Set(myAssignments.map(a => a.roundId)))
    if (!hostRoomIds.length && !assignedRoundIds.length) {
      return { list: [], page, pageSize, total: 0, hasMore: false }
    }
    const or: Prisma.DealerRoundWhereInput[] = []
    if (hostRoomIds.length) or.push({ roomId: { in: hostRoomIds } })
    if (assignedRoundIds.length) or.push({ id: { in: assignedRoundIds } })
    // 注意：DealerRound 与 DealerRoom 无 Prisma relation，gameKey 通过 room 校验在下文过滤
    const baseWhere: Prisma.DealerRoundWhereInput = {
      status: { in: TERMINAL_ROUND_STATUSES },
      OR: or,
    }
    const allRounds = await this.db.dealerRound.findMany({
      where: baseWhere,
      orderBy: [{ finishedAt: 'desc' }, { createdAt: 'desc' }],
    })
    const roomIds = Array.from(new Set(allRounds.map(r => r.roomId)))
    const rooms = await this.db.dealerRoom.findMany({ where: { id: { in: roomIds } } })
    const roomMap = new Map(rooms.map(r => [r.id, r]))
    const filtered = allRounds.filter(r => {
      const room = roomMap.get(r.roomId)
      return !!room && room.gameKey === gameKey
    })
    const total = filtered.length
    const pageRounds = filtered.slice(skip, skip + take)
    const pageRoundIds = pageRounds.map(r => r.id)
    const [assigns, ledgers, bets, members] = await Promise.all([
      this.db.dealerAssignment.findMany({ where: { roundId: { in: pageRoundIds }, clientKey } }),
      this.db.dealerScoreLedger.findMany({ where: { roundId: { in: pageRoundIds }, clientKey } }),
      this.db.dealerBet.findMany({ where: { roundId: { in: pageRoundIds }, clientKey } }),
      this.db.dealerMember.findMany({
        where: { clientKey, roomId: { in: pageRounds.map(r => r.roomId) } },
        select: { roomId: true, name: true },
      }),
    ])
    const assignMap = new Map(assigns.map(a => [a.roundId, a]))
    const betMap = new Map(bets.map(b => [b.roundId, b]))
    const ledgerMap = new Map<string, typeof ledgers>()
    for (const l of ledgers) {
      const arr = ledgerMap.get(l.roundId) || []
      arr.push(l)
      ledgerMap.set(l.roundId, arr)
    }
    const list = pageRounds.map(round => {
      const room = roomMap.get(round.roomId)!
      const board = boardOfRoom({
        boardSnapshot: (round.boardSnapshot || room.boardSnapshot) as unknown,
      })
      const isHost = room.hostClientKey === clientKey
      const a = assignMap.get(round.id) || null
      const ledgersOfMe = ledgerMap.get(round.id) || []
      const campDelta = ledgersOfMe
        .filter(l => l.kind === 'camp_win' || l.kind === 'camp_lose')
        .reduce((s, l) => s + (Number(l.delta) || 0), 0)
      const bet = betMap.get(round.id) || null
      const betDelta = bet ? bet.net : 0
      const isVoid = round.status === 'voided'
      const result = isVoid ? 'void' : isHost && !a ? 'host' : a && a.camp === round.winningCamp ? 'win' : 'lose'
      return {
        roundId: round.id,
        roomNo: room.roomNo,
        gameKey: room.gameKey,
        boardName: board.name,
        playerCount: board.playerCount,
        roundNo: round.roundNo,
        playedAt: (round.finishedAt || round.dealtAt || round.createdAt).getTime(),
        status: round.status,
        isHost,
        myRole: a && !isVoid
          ? {
              name: a.roleName,
              camp: a.camp,
              campName: campName(a.camp),
              icon: a.icon || '🎭',
            }
          : null,
        result,
        winningCamp: round.winningCamp || '',
        winningCampName: campName(round.winningCamp),
        campDelta: isVoid ? 0 : campDelta,
        betDelta: isVoid ? 0 : betDelta,
        totalDelta: isVoid ? 0 : campDelta + (isHost ? 0 : betDelta),
        betTier: bet ? bet.tier : 0,
        betStatus: bet ? bet.status : '',
      }
    })
    return { list, page, pageSize, total, hasMore: skip + list.length < total }
  }

  async recordDetail(roundIdRaw: string, clientKey: string) {
    const roundId = String(roundIdRaw || '')
    const round = await this.db.dealerRound.findUnique({ where: { id: roundId } })
    if (!round || !TERMINAL_ROUND_STATUSES.includes(round.status)) {
      throw new DealerException('DEALER_RECORD_NOT_FOUND', '记录不存在或已过期', HttpStatus.NOT_FOUND)
    }
    const room = await this.db.dealerRoom.findUnique({ where: { id: round.roomId } })
    if (!room) {
      throw new DealerException('DEALER_RECORD_NOT_FOUND', '记录不存在或已过期', HttpStatus.NOT_FOUND)
    }
    const isHost = room.hostClientKey === clientKey
    const assignments = await this.db.dealerAssignment.findMany({
      where: { roundId: round.id },
      orderBy: { seatNo: 'asc' },
    })
    const myAssignment = assignments.find(a => a.clientKey === clientKey) || null
    if (!isHost && !myAssignment) {
      throw new DealerException('DEALER_RECORD_NOT_FOUND', '记录不存在或已过期', HttpStatus.NOT_FOUND)
    }
    const [members, ledgers, bets] = await Promise.all([
      this.db.dealerMember.findMany({
        where: { id: { in: assignments.map(a => a.memberId) } },
        select: { id: true, name: true, avatarUrl: true },
      }),
      this.db.dealerScoreLedger.findMany({ where: { roundId: round.id } }),
      this.db.dealerBet.findMany({ where: { roundId: round.id } }),
    ])
    const memberMap = new Map(members.map(m => [m.id, m]))
    const ledgerByMember = new Map<string, typeof ledgers>()
    for (const l of ledgers) {
      const arr = ledgerByMember.get(l.memberId) || []
      arr.push(l)
      ledgerByMember.set(l.memberId, arr)
    }
    const betByMember = new Map(bets.map(b => [b.memberId, b]))
    const board = boardOfRoom({
      boardSnapshot: (round.boardSnapshot || room.boardSnapshot) as unknown,
    })
    const canViewRoles = round.status === 'settled'
    const seats = assignments.map(a => {
      const m = memberMap.get(a.memberId)
      const ls = ledgerByMember.get(a.memberId) || []
      const campDelta = ls
        .filter(l => l.kind === 'camp_win' || l.kind === 'camp_lose')
        .reduce((s, l) => s + (Number(l.delta) || 0), 0)
      return {
        seatNo: a.seatNo,
        memberId: a.memberId,
        name: m ? m.name : '星友',
        avatarUrl: m ? m.avatarUrl || '' : '',
        role: canViewRoles
          ? {
              roleKey: a.roleKey,
              name: a.roleName,
              camp: a.camp,
              campName: campName(a.camp),
              category: a.category,
              skillDesc: a.skillDesc || '',
              icon: a.icon || '🎭',
              isCustom: !!a.isCustom,
            }
          : null,
        campDelta: canViewRoles ? campDelta : null,
      }
    })
    const myLedgers = myAssignment ? ledgerByMember.get(myAssignment.memberId) || [] : []
    const myCampDelta = myLedgers
      .filter(l => l.kind === 'camp_win' || l.kind === 'camp_lose')
      .reduce((s, l) => s + (Number(l.delta) || 0), 0)
    const myBet = myAssignment ? betByMember.get(myAssignment.memberId) || null : null
    const myBetDelta = myBet ? myBet.net : 0
    return {
      roundId: round.id,
      roomNo: room.roomNo,
      gameKey: room.gameKey,
      boardName: board.name,
      playerCount: board.playerCount,
      roundNo: round.roundNo,
      roundStatus: round.status, // 顶层不可叫 status，避免被 ResponseInterceptor 误判为已包装
      winningCamp: round.winningCamp || '',
      winningCampName: campName(round.winningCamp),
      playedAt: (round.finishedAt || round.dealtAt || round.createdAt).getTime(),
      board,
      canViewRoles,
      seats,
      my: {
        memberId: myAssignment ? myAssignment.memberId : '',
        isHost,
        role: canViewRoles && myAssignment
          ? {
              name: myAssignment.roleName,
              camp: myAssignment.camp,
              campName: campName(myAssignment.camp),
              icon: myAssignment.icon || '🎭',
            }
          : null,
        campDelta: round.status === 'voided' ? 0 : myCampDelta,
        bet: myBet
          ? {
              tier: myBet.tier,
              stake: myBet.stake,
              status: myBet.status,
              payout: myBet.payout,
              net: myBet.net,
            }
          : null,
        totalDelta:
          round.status === 'voided' ? 0 : myCampDelta + (isHost ? 0 : myBetDelta),
      },
    }
  }

  /* ======================== 投注记录 ======================== */

  private async betViews(clientKey: string, where: Prisma.DealerBetWhereInput) {
    const rows = await this.db.dealerBet.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    const roomIds = Array.from(new Set(rows.map(r => r.roomId)))
    const roundIds = Array.from(new Set(rows.map(r => r.roundId)))
    const [rooms, rounds] = await Promise.all([
      this.db.dealerRoom.findMany({ where: { id: { in: roomIds } } }),
      this.db.dealerRound.findMany({ where: { id: { in: roundIds } } }),
    ])
    const roomMap = new Map(rooms.map(r => [r.id, r]))
    const roundMap = new Map(rounds.map(r => [r.id, r]))
    return rows.map(b => {
      const room = roomMap.get(b.roomId)
      const round = roundMap.get(b.roundId)
      const board = boardOfRoom({
        boardSnapshot: ((round && round.boardSnapshot) || (room && room.boardSnapshot) || {}) as unknown,
      })
      return {
        id: b.id,
        roomNo: room ? room.roomNo : '',
        boardName: board.name,
        playerCount: board.playerCount,
        roundNo: round ? round.roundNo : 0,
        createdAt: b.createdAt.getTime(),
        settledAt: b.settledAt ? b.settledAt.getTime() : null,
        tier: b.tier,
        stake: b.stake,
        status: b.status,
        payout: b.payout,
        net: b.net,
      }
    })
  }

  async listBets(clientKey: string, query: Record<string, unknown> = {}) {
    const { page, pageSize, skip, take } = pageArgs(query)
    const status = String(query.status || '')
    const where: Prisma.DealerBetWhereInput = { clientKey }
    if (status && ['pending', 'won', 'lost', 'refunded', 'withdrawn'].includes(status)) {
      where.status = status
    }
    const total = await this.db.dealerBet.count({ where })
    const all = await this.betViews(clientKey, where)
    // betViews 已按时间倒序；分页在内存切片（单用户投注量级较小）
    const list = all.slice(skip, skip + take)
    return { list, page, pageSize, total, hasMore: skip + list.length < total }
  }

  async betsSummary(clientKey: string) {
    const rows = await this.db.dealerBet.findMany({
      where: { clientKey },
      select: { stake: true, status: true, net: true },
    })
    let totalStake = 0
    let netProfit = 0
    let winCount = 0
    let loseCount = 0
    for (const b of rows) {
      if (b.status !== 'withdrawn') totalStake += b.stake
      if (b.status === 'won') {
        winCount++
        netProfit += b.net
      } else if (b.status === 'lost') {
        loseCount++
        netProfit += b.net
      }
    }
    const decided = winCount + loseCount
    const hitRate = decided ? Math.round((winCount / decided) * 1000) / 10 : 0
    return { totalStake, netProfit, winCount, loseCount, hitRate }
  }

  /* ======================== 过期房间清理（定时任务） ======================== */

  async cleanupStaleRooms() {
    const config = await this.catalog.getRuntimeConfig()
    const now = Date.now()
    const rooms = await this.db.dealerRoom.findMany({ where: { status: { not: 'closed' } } })
    let cleaned = 0
    for (const room of rooms) {
      const idleDeadline = room.updatedAt.getTime() + config.roomIdleCloseHours * 3600 * 1000
      const ageDeadline = room.createdAt.getTime() + config.roomMaxAgeHours * 3600 * 1000
      if (now < idleDeadline && now < ageDeadline) continue
      try {
        await this.withRoomLock(room.id, async () => {
          const current = await this.db.dealerRoom.findUnique({ where: { id: room.id } })
          if (!current || current.status === 'closed') return
          const round = await this.currentRoundOf(current)
          await this.db.$transaction(async tx => {
            if (round && round.status === 'dealt') {
              await tx.dealerRound.updateMany({
                where: { id: round.id, status: 'dealt' },
                data: { status: 'voided', finishedAt: new Date(), settledByClientKey: 'system:expired' },
              })
            }
            if (round) {
              const bets = await tx.dealerBet.findMany({
                where: { roundId: round.id, status: 'pending' },
              })
              for (const bet of bets) {
                await this.refundPendingBetInTx(tx, bet, 'refunded', 'room_expired')
              }
            }
            await tx.dealerRoom.update({
              where: { id: current.id },
              data: { status: 'closed', closedAt: new Date() },
            })
          })
          cleaned++
        })
        pushRoom(room.id, 'room.closed', { reason: 'expired' })
      } catch (err) {
        console.error('[dealer] cleanup room failed', room.id, err instanceof Error ? err.message : err)
      }
    }
    return { cleaned }
  }
}
