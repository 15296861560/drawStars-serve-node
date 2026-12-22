/**
 * 五子棋：匹配 / 加入 / 对局查询 / 落子 / 认输 / 我的对局
 * - 15×15 服务端判定，押注在加入/开局时冻结：
 *   · 好友/随机对局：胜者拿走 2×押注×95%，和棋退还双方押注
 *   · 机器人对局：开局即扣押注，玩家胜利得 2×押注（全额），失败/中途退出不返还，和棋退还押注
 * - 回合超时 30s（累计 2 次判负；机器人对局超时直接判负），离开视为认输
 */
import { Injectable } from '@nestjs/common'
import type { PetGomokuMatch, Prisma } from '@prisma/client'
import { PetCoreService } from './pet.core.service'
import { PetException } from './pet.exception'
import {
  GOMOKU_BOT_DIFFICULTIES,
  GOMOKU_BOT_DIFFICULTY_LABELS,
  GOMOKU_BOT_TIERS,
  PET_CODES,
} from './pet.constants'
import { dayKey, genId, shanghaiDayStart } from './pet.util'
import { pushMatch, pushUser } from './pet.ws'
import { pickBotMove } from './pet.gomoku.bot'

const SIZE = 15
const emptyBoard = () => Array.from({ length: SIZE }, () => Array<number>(SIZE).fill(0))

type BotTier = { bet: number; difficulty: string }

@Injectable()
export class PetGomokuService {
  constructor(private readonly core: PetCoreService) {}

  private uid(raw: string): bigint {
    if (!/^\d+$/.test(String(raw))) throw new PetException(PET_CODES.INVALID_PARAM, '对局不存在')
    return BigInt(raw)
  }

  private normalizeBotTiers(raw: unknown): BotTier[] {
    const list = Array.isArray(raw) ? raw : []
    return GOMOKU_BOT_TIERS.map((fallback, i) => {
      const item = list[i] && typeof list[i] === 'object' ? (list[i] as Record<string, unknown>) : {}
      const bet = Math.floor(Number(item.bet))
      const difficulty = String(item.difficulty || fallback.difficulty)
      return {
        bet: Number.isFinite(bet) && bet > 0 ? bet : fallback.bet,
        difficulty: (GOMOKU_BOT_DIFFICULTIES as readonly string[]).includes(difficulty)
          ? difficulty
          : fallback.difficulty,
      }
    })
  }

  private async config() {
    const cfg = await this.core.getConfig('gomoku')
    const bets = (Array.isArray(cfg.bets) ? cfg.bets : [])
      .map(v => Math.floor(Number(v)))
      .filter(v => Number.isFinite(v) && v > 0)
    return {
      bets: bets.length ? bets : [10, 50, 100],
      botTiers: this.normalizeBotTiers(cfg.botTiers),
      dailyLimit: Number(cfg.dailyLimit) || 5,
      turnSeconds: Number(cfg.turnSeconds) || 30,
      timeoutLimit: Number(cfg.timeoutLimit) || 2,
      winRate: Number(cfg.winRate) || 0.95,
      winGrowth: Number(cfg.winGrowth) || 8,
      loseGrowth: Number(cfg.loseGrowth) || 3,
    }
  }

  private async todayCount(userId: bigint) {
    const start = shanghaiDayStart()
    return this.core.db.petGomokuMatch.count({
      where: {
        createdAt: { gte: start },
        OR: [{ blackUserId: userId }, { whiteUserId: userId }],
      },
    })
  }

  private async assertDaily(userId: bigint) {
    const cfg = await this.config()
    const count = await this.todayCount(userId)
    if (count >= cfg.dailyLimit) {
      throw new PetException(PET_CODES.DAILY_LIMIT, `今日对局已达 ${cfg.dailyLimit} 局`)
    }
  }

  /** 大厅配置：押注档位、机器人三档（含难度文案）、结算比例 */
  async meta(auth: Record<string, unknown>) {
    this.core.uidOf(auth)
    const cfg = await this.config()
    return {
      bets: cfg.bets,
      botTiers: cfg.botTiers.map(t => ({
        bet: t.bet,
        difficulty: t.difficulty,
        difficultyLabel: GOMOKU_BOT_DIFFICULTY_LABELS[t.difficulty] || t.difficulty,
      })),
      dailyLimit: cfg.dailyLimit,
      winRate: cfg.winRate,
    }
  }

  async match(auth: Record<string, unknown>, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const switchCfg = await this.core.getConfig('switch')
    if (switchCfg.gomokuEnabled === false) {
      throw new PetException(PET_CODES.MODULE_OFF, '五子棋暂未开放')
    }
    await this.core.requirePet(userId)
    await this.assertDaily(userId)
    const cfg = await this.config()

    const mode: 'random' | 'friend' | 'bot' =
      body.mode === 'friend' ? 'friend' : body.mode === 'bot' ? 'bot' : 'random'
    let bet = Number(body.bet) || cfg.bets[0]
    let botLevel: string | null = null
    if (mode === 'bot') {
      bet = Number(body.bet) || cfg.botTiers[0].bet
      const tier = cfg.botTiers.find(t => t.bet === bet)
      if (!tier) throw new PetException(PET_CODES.INVALID_PARAM, '机器人押注档位不合法')
      botLevel = tier.difficulty
    } else if (!cfg.bets.includes(bet)) {
      throw new PetException(PET_CODES.INVALID_PARAM, '押注档位不合法')
    }

    const wallet = await this.core.getWallet(userId)
    if (wallet.coins < bet) throw new PetException(PET_CODES.COIN_NOT_ENOUGH, '金币不足以押注')

    if (mode === 'bot') {
      const matchId = genId()
      const now = new Date()
      const created = await this.core.db.$transaction(async tx => {
        await this.core.addCoins(tx, userId, -bet, 'gomoku_bet', matchId, '五子棋机器人押注')
        return tx.petGomokuMatch.create({
          data: {
            id: matchId,
            blackUserId: userId,
            whiteUserId: null,
            mode: 'bot',
            botLevel,
            bet,
            status: 'playing',
            boardJson: emptyBoard() as unknown as Prisma.InputJsonValue,
            movesJson: [] as unknown as Prisma.InputJsonValue,
            startedAt: now,
            turnUserId: userId,
            turnStartedAt: now,
          },
        })
      })
      return { match: await this.view(created, userId), waitSeconds: 0, mode }
    }

    if (mode === 'friend') {
      const friendRaw = String(body.friendUserId || '')
      if (!/^\d+$/.test(friendRaw)) throw new PetException(PET_CODES.INVALID_PARAM, '请选择一位宠友')
      const friendId = BigInt(friendRaw)
      if (friendId === userId) throw new PetException(PET_CODES.INVALID_PARAM, '不能邀请自己')
      const friendPet = await this.core.getPet(friendId)
      if (!friendPet) throw new PetException(PET_CODES.INVALID_PARAM, '对方还没有领养宠物')
      const created = await this.core.db.petGomokuMatch.create({
        data: {
          id: genId(),
          blackUserId: userId,
          whiteUserId: friendId,
          mode: 'friend',
          bet,
          status: 'waiting',
          boardJson: emptyBoard() as unknown as Prisma.InputJsonValue,
          movesJson: [] as unknown as Prisma.InputJsonValue,
        },
      })
      // 给被邀请的宠友发站内邀请通知（顶部通知栏点击直接进入房间）
      const myName = await this.core.getUserName(userId)
      await this.core.addNotification(
        friendId,
        'gomoku_invite',
        `${myName} 邀请你对弈五子棋`,
        `押注 ${bet} 金币 · 点击直接加入房间`,
        { matchId: created.id, bet, fromUserId: String(userId), fromName: myName }
      )
      pushUser(friendId, 'pet.gomoku_invite', {
        matchId: created.id,
        bet,
        fromName: myName,
      })
      return { match: await this.view(created, userId), waitSeconds: 60, mode }
    }

    const waiting = await this.core.db.petGomokuMatch.findFirst({
      where: {
        status: 'waiting',
        mode: 'random',
        bet,
        whiteUserId: null,
        blackUserId: { not: userId },
      },
      orderBy: { createdAt: 'asc' },
    })
    if (waiting) {
      const joined = await this.joinMatch(waiting, userId)
      return { match: await this.view(joined, userId), waitSeconds: 0, mode }
    }
    const created = await this.core.db.petGomokuMatch.create({
      data: {
        id: genId(),
        blackUserId: userId,
        whiteUserId: null,
        mode: 'random',
        bet,
        status: 'waiting',
        boardJson: emptyBoard() as unknown as Prisma.InputJsonValue,
        movesJson: [] as unknown as Prisma.InputJsonValue,
      },
    })
    return { match: await this.view(created, userId), waitSeconds: 60, mode }
  }

  async join(auth: Record<string, unknown>, matchId: string) {
    const userId = this.core.uidOf(auth)
    const match = await this.core.db.petGomokuMatch.findUnique({ where: { id: matchId } })
    if (!match) throw new PetException(PET_CODES.INVALID_PARAM, '对局不存在')
    if (match.mode === 'bot') throw new PetException(PET_CODES.INVALID_PARAM, '机器人对局无需加入')
    if (match.blackUserId === userId) return { match: await this.view(match, userId) }
    await this.assertDaily(userId)
    const joined = await this.joinMatch(match, userId)
    await this.markInvitesRead(userId, matchId)
    return { match: await this.view(joined, userId) }
  }

  private async joinMatch(match: PetGomokuMatch, userId: bigint): Promise<PetGomokuMatch> {
    if (match.status !== 'waiting') throw new PetException(PET_CODES.GAME_OVER, '对局已开始或已结束')
    if (match.whiteUserId && match.whiteUserId !== userId) {
      throw new PetException(PET_CODES.MATCH_FULL, '对局已满')
    }
    if (match.blackUserId === userId) throw new PetException(PET_CODES.INVALID_PARAM, '不能加入自己的对局')
    const [mine, black] = await Promise.all([
      this.core.getWallet(userId),
      this.core.getWallet(match.blackUserId),
    ])
    if (mine.coins < match.bet || black.coins < match.bet) {
      throw new PetException(PET_CODES.COIN_NOT_ENOUGH, '有一方金币不足以押注')
    }
    const now = new Date()
    const updated = await this.core.db.$transaction(async tx => {
      await this.core.addCoins(tx, match.blackUserId, -match.bet, 'gomoku_bet', match.id, '五子棋押注')
      await this.core.addCoins(tx, userId, -match.bet, 'gomoku_bet', match.id, '五子棋押注')
      return tx.petGomokuMatch.update({
        where: { id: match.id },
        data: {
          whiteUserId: userId,
          status: 'playing',
          startedAt: now,
          turnUserId: match.blackUserId,
          turnStartedAt: now,
          boardJson: emptyBoard() as unknown as Prisma.InputJsonValue,
          movesJson: [] as unknown as Prisma.InputJsonValue,
        },
      })
    })
    pushMatch(match.id, 'match.ready', { matchId: match.id })
    return updated
  }

  async get(auth: Record<string, unknown>, matchId: string) {
    const userId = this.core.uidOf(auth)
    let match = await this.core.db.petGomokuMatch.findUnique({ where: { id: matchId } })
    if (!match) throw new PetException(PET_CODES.INVALID_PARAM, '对局不存在')
    if (match.blackUserId !== userId && match.whiteUserId !== userId) {
      throw new PetException(PET_CODES.NOT_OWNER, '你不在这一局里')
    }
    match = await this.checkTimeout(match)
    return {
      match: await this.view(match, userId),
      me: { color: match.blackUserId === userId ? 'black' : 'white' },
      canMove: match.status === 'playing' && match.turnUserId === userId,
    }
  }

  async move(auth: Record<string, unknown>, matchId: string, body: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    let match = await this.core.db.petGomokuMatch.findUnique({ where: { id: matchId } })
    if (!match) throw new PetException(PET_CODES.INVALID_PARAM, '对局不存在')
    if (match.blackUserId !== userId && match.whiteUserId !== userId) {
      throw new PetException(PET_CODES.NOT_OWNER, '你不在这一局里')
    }
    match = await this.checkTimeout(match)
    if (match.status !== 'playing') throw new PetException(PET_CODES.GAME_OVER, '对局已结束')
    if (match.turnUserId !== userId) throw new PetException(PET_CODES.RATE_LIMIT, '还没轮到你落子')
    const x = Math.floor(Number(body.x))
    const y = Math.floor(Number(body.y))
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= SIZE || y >= SIZE) {
      throw new PetException(PET_CODES.INVALID_PARAM, '落子位置不合法')
    }
    const board = (match.boardJson as number[][]) || emptyBoard()
    if (board[y][x] !== 0) throw new PetException(PET_CODES.INVALID_PARAM, '这里已经有棋子了')
    const color = match.blackUserId === userId ? 1 : 2
    board[y][x] = color
    const moves = ((match.movesJson as Array<Record<string, unknown>>) || []).concat({
      x,
      y,
      color,
      userId: String(userId),
      at: Date.now(),
    })
    const win = this.checkWin(board, x, y, color)
    const full = moves.length >= SIZE * SIZE
    if (win) {
      await this.saveBoard(match.id, board, moves)
      const finished = await this.finish(match.id, userId, 'five')
      pushMatch(match.id, 'finish', { winnerUserId: String(userId), reason: 'five' })
      return { match: await this.view(finished, userId), finish: { winnerUserId: String(userId), reason: 'five' } }
    }
    if (full) {
      await this.saveBoard(match.id, board, moves)
      const finished = await this.finish(match.id, null, 'draw')
      pushMatch(match.id, 'finish', { winnerUserId: null, reason: 'draw' })
      return { match: await this.view(finished, userId), finish: { winnerUserId: null, reason: 'draw' } }
    }

    // 机器人对局：玩家落子后由服务端立即计算机器人回应
    if (match.mode === 'bot') {
      const botPoint = pickBotMove(board, match.botLevel || 'easy')
      if (botPoint && board[botPoint.y][botPoint.x] === 0) {
        board[botPoint.y][botPoint.x] = 2
        moves.push({ x: botPoint.x, y: botPoint.y, color: 2, userId: 'bot', at: Date.now() })
        const botWin = this.checkWin(board, botPoint.x, botPoint.y, 2)
        const fullAfter = moves.length >= SIZE * SIZE
        if (botWin) {
          await this.saveBoard(match.id, board, moves)
          const finished = await this.finish(match.id, null, 'five')
          pushMatch(match.id, 'finish', { winnerUserId: null, reason: 'five' })
          return { match: await this.view(finished, userId), finish: { winnerUserId: null, reason: 'five' } }
        }
        if (fullAfter) {
          await this.saveBoard(match.id, board, moves)
          const finished = await this.finish(match.id, null, 'draw')
          pushMatch(match.id, 'finish', { winnerUserId: null, reason: 'draw' })
          return { match: await this.view(finished, userId), finish: { winnerUserId: null, reason: 'draw' } }
        }
      }
    }

    const nextTurn =
      match.mode === 'bot'
        ? match.blackUserId
        : match.blackUserId === userId
          ? match.whiteUserId
          : match.blackUserId
    const updated = await this.core.db.petGomokuMatch.update({
      where: { id: match.id },
      data: {
        boardJson: board as unknown as Prisma.InputJsonValue,
        movesJson: moves as unknown as Prisma.InputJsonValue,
        turnUserId: nextTurn,
        turnStartedAt: new Date(),
      },
    })
    pushMatch(match.id, 'move.ack', { x, y, color, userId: String(userId), turnUserId: String(nextTurn) })
    return { match: await this.view(updated, userId) }
  }

  private async saveBoard(matchId: string, board: number[][], moves: Array<Record<string, unknown>>) {
    await this.core.db.petGomokuMatch.update({
      where: { id: matchId },
      data: {
        boardJson: board as unknown as Prisma.InputJsonValue,
        movesJson: moves as unknown as Prisma.InputJsonValue,
      },
    })
  }

  async leave(auth: Record<string, unknown>, matchId: string) {
    const userId = this.core.uidOf(auth)
    const match = await this.core.db.petGomokuMatch.findUnique({ where: { id: matchId } })
    if (!match) throw new PetException(PET_CODES.INVALID_PARAM, '对局不存在')
    if (match.blackUserId !== userId && match.whiteUserId !== userId) {
      throw new PetException(PET_CODES.NOT_OWNER, '你不在这一局里')
    }
    if (match.status === 'waiting') {
      const cancelled = await this.core.db.petGomokuMatch.update({
        where: { id: match.id },
        data: { status: 'cancelled', endedAt: new Date(), finishReason: 'cancel' },
      })
      if (match.mode === 'friend' && match.whiteUserId) {
        await this.markInvitesRead(match.whiteUserId, match.id)
      }
      return { match: await this.view(cancelled, userId) }
    }
    if (match.status !== 'playing') return { match: await this.view(match, userId) }
    const winner = match.mode === 'bot' ? null : match.blackUserId === userId ? match.whiteUserId : match.blackUserId
    const finished = await this.finish(match.id, winner, 'leave')
    pushMatch(match.id, 'finish', { winnerUserId: winner ? String(winner) : null, reason: 'leave' })
    return { match: await this.view(finished, userId) }
  }

  async mine(auth: Record<string, unknown>, query: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const page = Math.min(100000, Math.max(1, Number(query.page) || 1))
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20))
    const where = { OR: [{ blackUserId: userId }, { whiteUserId: userId }] }
    const [total, rows, cfg, count] = await Promise.all([
      this.core.db.petGomokuMatch.count({ where }),
      this.core.db.petGomokuMatch.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.config(),
      this.todayCount(userId),
    ])
    const list: unknown[] = []
    for (const r of rows) list.push(await this.view(r, userId))
    return { list, total, page, pageSize, todayRemaining: Math.max(0, cfg.dailyLimit - count) }
  }

  /* ---------- 内部 ---------- */

  private async markInvitesRead(userId: bigint, matchId: string) {
    try {
      const rows = await this.core.db.petNotification.findMany({
        where: { userId, type: 'gomoku_invite', readAt: null },
        select: { id: true, payloadJson: true },
      })
      const ids = rows
        .filter(r => {
          const payload = (r.payloadJson || {}) as Record<string, unknown>
          return String(payload.matchId || '') === matchId
        })
        .map(r => r.id)
      if (ids.length) {
        await this.core.db.petNotification.updateMany({
          where: { id: { in: ids } },
          data: { readAt: new Date() },
        })
      }
    } catch {
      /* 通知已读失败不影响对局 */
    }
  }

  private checkWin(board: number[][], x: number, y: number, color: number): boolean {
    const dirs = [
      [1, 0],
      [0, 1],
      [1, 1],
      [1, -1],
    ]
    for (const [dx, dy] of dirs) {
      let count = 1
      for (const sign of [1, -1]) {
        let nx = x + dx * sign
        let ny = y + dy * sign
        while (
          nx >= 0 &&
          ny >= 0 &&
          nx < SIZE &&
          ny < SIZE &&
          board[ny][nx] === color
        ) {
          count++
          nx += dx * sign
          ny += dy * sign
        }
      }
      if (count >= 5) return true
    }
    return false
  }

  private async checkTimeout(match: PetGomokuMatch): Promise<PetGomokuMatch> {
    if (match.status !== 'playing' || !match.turnStartedAt || !match.turnUserId) return match
    const cfg = await this.config()
    const elapsed = Date.now() - new Date(match.turnStartedAt).getTime()
    if (elapsed <= cfg.turnSeconds * 1000) return match
    if (match.mode === 'bot') {
      // 机器人对局只有玩家会超时：直接判负，押注不返还
      const finished = await this.finish(match.id, null, 'timeout')
      pushMatch(match.id, 'timeout', { userId: String(match.turnUserId), winnerUserId: null })
      return finished
    }
    const turn = match.turnUserId
    const isBlack = turn === match.blackUserId
    const timeouts = (isBlack ? match.blackTimeouts : match.whiteTimeouts) + 1
    const opponent = isBlack ? match.whiteUserId : match.blackUserId
    if (timeouts >= cfg.timeoutLimit) {
      const finished = await this.finish(match.id, opponent, 'timeout')
      pushMatch(match.id, 'timeout', {
        userId: String(turn),
        winnerUserId: opponent ? String(opponent) : null,
      })
      return finished
    }
    return this.core.db.petGomokuMatch.update({
      where: { id: match.id },
      data: isBlack
        ? { blackTimeouts: timeouts, turnUserId: opponent, turnStartedAt: new Date() }
        : { whiteTimeouts: timeouts, turnUserId: opponent, turnStartedAt: new Date() },
    })
  }

  private async finish(matchId: string, winnerUserId: bigint | null, reason: string) {
    const match = await this.core.db.petGomokuMatch.findUnique({ where: { id: matchId } })
    if (!match) throw new PetException(PET_CODES.INVALID_PARAM, '对局不存在')
    if (match.status === 'finished') return match
    const cfg = await this.config()
    const blackId = match.blackUserId
    const whiteId = match.whiteUserId
    const bet = match.bet
    const isBot = match.mode === 'bot'
    const isDraw = reason === 'draw'
    const payout = isBot ? bet * 2 : Math.round(bet * 2 * cfg.winRate)
    const updated = await this.core.db.$transaction(async tx => {
      if (isBot) {
        if (isDraw) {
          await this.core.addCoins(tx, blackId, bet, 'gomoku_refund', match.id, '五子棋和棋退还')
        } else if (winnerUserId === blackId) {
          await this.core.addCoins(tx, blackId, payout, 'gomoku_win', match.id, '五子棋机器人胜利')
        }
        // 机器人获胜 / 玩家中途退出：押注不返还
      } else if (isDraw) {
        await this.core.addCoins(tx, blackId, bet, 'gomoku_refund', match.id, '五子棋和棋退还')
        if (whiteId) await this.core.addCoins(tx, whiteId, bet, 'gomoku_refund', match.id, '五子棋和棋退还')
      } else if (winnerUserId) {
        await this.core.addCoins(tx, winnerUserId, payout, 'gomoku_win', match.id, '五子棋胜利')
      }
      return tx.petGomokuMatch.update({
        where: { id: match.id },
        data: {
          status: 'finished',
          winnerUserId,
          finishReason: reason,
          endedAt: new Date(),
          turnUserId: null,
        },
      })
    })
    // 成长结算（双方；机器人对局仅玩家有真实宠物档案）
    const participants = [blackId, whiteId].filter((x): x is bigint => Boolean(x))
    for (const uid of participants) {
      const pet = await this.core.getPet(uid)
      if (!pet) continue
      const isWinner = winnerUserId !== null && uid === winnerUserId
      const delta = isDraw ? cfg.loseGrowth : isWinner ? cfg.winGrowth : cfg.loseGrowth
      const grown = await this.core.applyGrowth(this.core.db, pet, delta)
      await this.core.addEvent(
        uid,
        isDraw ? 'gomoku_draw' : isWinner ? 'gomoku_win' : 'gomoku_lose',
        isDraw
          ? '五子棋握手言和'
          : isWinner
            ? `五子棋赢了一局，+${payout} 金币`
            : '五子棋惜败一局'
      )
      await this.core.checkSkins(uid, grown.pet)
    }
    return updated
  }

  private async view(match: PetGomokuMatch, viewerId: bigint) {
    const isBot = match.mode === 'bot'
    const ids = [match.blackUserId, match.whiteUserId].filter((x): x is bigint => Boolean(x))
    const [names, pets] = await Promise.all([
      this.core.getUserNames(ids),
      ids.length ? this.core.db.pet.findMany({ where: { userId: { in: ids } } }) : [],
    ])
    const petMap: Record<string, { name: string; level: number; species: string }> = {}
    for (const p of pets) petMap[String(p.userId)] = { name: p.name, level: p.level, species: p.species }
    const person = (id: bigint | null) => {
      if (!id) return null
      const pet = petMap[String(id)]
      return {
        userId: String(id),
        name: names[String(id)] || '星旅人',
        petName: pet ? pet.name : '',
        level: pet ? pet.level : 1,
      }
    }
    const botLevel = match.botLevel || (isBot ? 'easy' : null)
    const white = isBot
      ? {
          userId: 'bot',
          name: '星宝机器人',
          petName: `${(botLevel && GOMOKU_BOT_DIFFICULTY_LABELS[botLevel]) || '简单'}棋手`,
          level: 1,
          isBot: true,
        }
      : person(match.whiteUserId)
    const cfg = await this.config()
    const remainingSeconds =
      match.status === 'playing' && match.turnStartedAt
        ? Math.max(0, cfg.turnSeconds - Math.floor((Date.now() - new Date(match.turnStartedAt).getTime()) / 1000))
        : 0
    return {
      id: match.id,
      mode: match.mode,
      botLevel,
      bet: match.bet,
      status: match.status,
      board: (match.boardJson as number[][]) || emptyBoard(),
      moves: (match.movesJson as unknown[]) || [],
      black: person(match.blackUserId),
      white,
      turnUserId: match.turnUserId ? String(match.turnUserId) : null,
      turnStartedAt: match.turnStartedAt,
      remainingSeconds,
      winnerUserId: match.winnerUserId ? String(match.winnerUserId) : null,
      finishReason: match.finishReason,
      startedAt: match.startedAt,
      endedAt: match.endedAt,
      createdAt: match.createdAt,
      me: {
        color: match.blackUserId === viewerId ? 'black' : match.whiteUserId === viewerId ? 'white' : '',
      },
      canMove: match.status === 'playing' && match.turnUserId === viewerId,
      today: dayKey(),
    }
  }
}
