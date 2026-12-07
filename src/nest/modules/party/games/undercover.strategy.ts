/**
 * 派对卧底 undercover 策略：服务端权威状态机 + per-viewer 定向广播
 * 参照 draw.strategy.ts 范式（状态机 / 容量保护 / PartyRound 写档 / 超时自动推进）。
 *
 * 阶段机：
 *   deal（发词，每人只见自己的词与身份）
 *   → describe（轮流描述，30s/人，超时跳过）
 *   → vote（投票，15s，超时弃票）
 *   → reveal（揭晓出局，公布身份，停 2.6s）
 *   → 循环 至胜负
 *   → end（明牌 + 胜负，会话转 SETTLING，广播 gameover）
 *
 * 服务端权威（AC-2）：词下发、计票、出局、胜负判定均在此文件；
 * 客户端只发送 undercover.describe / undercover.quick / undercover.vote，不做任何计算。
 * 描述文本走 msgSecCheck（mg 凭证），命中拦截不广播。
 */
import type { Prisma, PartySession, PartySessionPlayer } from '@prisma/client'
import { PrismaService } from '../../../prisma/prisma.service'
import { broadcastChannel } from '../../../../public/ws/ws-hub'
import type { WsMember } from '../../../../public/ws/ws-hub'
import { pickUndercoverPair, UNDERCOVER_THEMES } from '../data/undercover-words'
import { channelOf, genId, partyEnvelope, shuffleSeed, toStringArray } from '../party.util'
import type { GameStrategy, GameWsEvent } from './party.strategy'
import type { PartyContentService } from '../party.content.service'

/* ---------- 常量 ---------- */
const DESCRIBE_SECONDS = 30 // 每人描述限时
const VOTE_SECONDS = 15 // 投票限时
const REVEAL_HOLD_MS = 2600 // 揭晓停留
const STATE_CAP = 100 // 内存运行时容量保护（FIFO 驱逐）
const TEXT_MAX = 100 // 单条描述字数上限
const FALLBACK_NAME = '星河旅人'
const FALLBACK_CIV = '星空'
const FALLBACK_SPY = '流星'

/** 存活人数 → 卧底数：4–5 人 1 名，6+ 人 2 名（PRD 4.4） */
function spyCountOf(playerCount: number): number {
  return playerCount >= 6 ? 2 : 1
}

/* ---------- 运行时类型 ---------- */
type UcRole = 'civ' | 'spy'
type UcPhase = 'deal' | 'describe' | 'vote' | 'reveal' | 'end'

interface UcPlayer {
  key: string
  name: string
  role: UcRole
  word: string // 本人视角：civ 拿 civ 词，spy 拿 spy 词
  alive: boolean
}

interface SessionRuntime {
  sessionId: string
  hostKey: string
  players: Map<string, UcPlayer>
  /** 描述顺序（存活者 clientKey 列表，每轮重算） */
  orderKeys: string[]
  roundNo: number
  phase: UcPhase
  civWord: string
  spyWord: string
  theme: string
  level: string
  usedCivs: string[]
  /** describe 阶段：当前轮到的下标（orderKeys） */
  describeIndex: number
  /** vote 阶段：投票者 → 目标 clientKey */
  votes: Map<string, string>
  deadlineAt: number
  timer: ReturnType<typeof setTimeout> | null
  settled: boolean // 当前 reveal/vote 是否已收口（防重入）
  finished: boolean
}

export class UndercoverStrategy implements GameStrategy {
  private readonly states = new Map<string, SessionRuntime>()

  constructor(
    private readonly prisma: PrismaService,
    private readonly contentService: PartyContentService,
  ) {}

  /* ---------- helpers ---------- */

  private vid(key: string, viewer: string): string {
    return key === viewer ? 'u_me' : key
  }

  private nameOf(state: SessionRuntime, key: string): string {
    return state.players.get(key)?.name || FALLBACK_NAME
  }

  private emit(
    sessionId: string,
    type: string,
    makeData: (viewerKey: string) => Record<string, unknown>,
  ): void {
    const channelId = channelOf(sessionId)
    broadcastChannel(channelId, viewer => partyEnvelope(channelId, type, makeData(viewer)))
  }

  private clearTimer(state: SessionRuntime): void {
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
  }

  private aliveKeys(state: SessionRuntime): string[] {
    return state.orderKeys.filter(k => state.players.get(k)?.alive)
  }

  /* ---------- GameStrategy: 开局编排 ---------- */

  async initRound(session: PartySession, players: PartySessionPlayer[]): Promise<void> {
    const existing = this.states.get(session.id)
    if (existing && !existing.finished) return // 防重：进行中忽略重复 start
    if (existing && existing.finished) this.states.delete(session.id)

    const joined = players.slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    if (joined.length < 4) return // 卧底至少 4 人；不足则不编排（客户端提示）

    // 选词对（按会话 level 映射难度；排除已用词）
    const levelMap: Record<string, string> = { gentle: 'easy', standard: 'mid', starry: 'hard' }
    const level = levelMap[session.level] || 'mid'
    const themes = toStringArray(session.themeTags).filter(t => UNDERCOVER_THEMES.includes(t))
    let picked = pickUndercoverPair({
      themes: themes.length ? themes : undefined,
      level,
      exclude: [],
    })
    if (!picked || !picked.civ || picked.civ === picked.spy) {
      picked = { civ: FALLBACK_CIV, spy: FALLBACK_SPY, theme: '星野', level }
    }

    // 分配身份：随机选 spyCount 个位置当卧底（种子乱序保证随机且同会话稳定）
    const orderKeys = shuffleSeed(joined.map(p => p.clientKey), 'uc_order_' + session.id)
    const spyCount = spyCountOf(joined.length)
    const spyKeys = new Set(orderKeys.slice(0, spyCount))
    const playersMap = new Map<string, UcPlayer>()
    for (const p of joined) {
      const isSpy = spyKeys.has(p.clientKey)
      playersMap.set(p.clientKey, {
        key: p.clientKey,
        name: p.name || FALLBACK_NAME,
        role: isSpy ? 'spy' : 'civ',
        word: isSpy ? picked.spy : picked.civ,
        alive: true,
      })
    }
    const host = joined.find(p => p.isHost)

    const state: SessionRuntime = {
      sessionId: session.id,
      hostKey: host ? host.clientKey : orderKeys[0] || '',
      players: playersMap,
      orderKeys,
      roundNo: 1,
      phase: 'deal',
      civWord: picked.civ,
      spyWord: picked.spy,
      theme: picked.theme,
      level: picked.level,
      usedCivs: [picked.civ],
      describeIndex: 0,
      votes: new Map(),
      deadlineAt: 0,
      timer: null,
      settled: false,
      finished: false,
    }
    this.states.set(session.id, state)
    while (this.states.size > STATE_CAP) {
      const oldest = this.states.keys().next().value
      if (oldest === undefined) break
      this.states.delete(oldest)
    }

    // 发词（per-viewer：每人只见自己的词与身份，他人仅见存活状态）
    this.emit(state.sessionId, 'undercover.deal', viewer => {
      const me = state.players.get(viewer)
      return {
        round: state.roundNo,
        myRole: me ? me.role : 'observer',
        myWord: me ? me.word : '',
        spyCount,
        players: state.orderKeys.map(k => ({
          id: this.vid(k, viewer),
          name: this.nameOf(state, k),
          alive: true,
        })),
      }
    })

    // 进入描述阶段：从第一个存活者开始
    this.enterDescribe(state)
  }

  /* ---------- 阶段推进 ---------- */

  /** 进入描述阶段（新一轮的第一个描述者） */
  private enterDescribe(state: SessionRuntime): void {
    if (state.finished) return
    state.phase = 'describe'
    state.settled = false
    state.describeIndex = 0
    this.broadcastTurn(state)
  }

  /** 广播当前轮到谁，并启动描述倒计时 */
  private broadcastTurn(state: SessionRuntime): void {
    const alive = this.aliveKeys(state)
    if (state.describeIndex >= alive.length) {
      // 全员描述完毕 → 进入投票
      this.enterVote(state)
      return
    }
    const speakerKey = alive[state.describeIndex]
    state.deadlineAt = Date.now() + DESCRIBE_SECONDS * 1000
    this.clearTimer(state)
    state.timer = setTimeout(() => {
      state.timer = null
      // 超时：当前描述者跳过，推进到下一位
      this.advanceDescribe(state)
    }, DESCRIBE_SECONDS * 1000)

    this.emit(state.sessionId, 'undercover.turn', viewer => ({
      round: state.roundNo,
      speakerId: this.vid(speakerKey, viewer),
      speakerName: this.nameOf(state, speakerKey),
      seconds: DESCRIBE_SECONDS,
    }))
  }

  /** 推进到下一位描述者（或进入投票） */
  private advanceDescribe(state: SessionRuntime): void {
    if (state.finished || state.phase !== 'describe') return
    state.describeIndex += 1
    this.broadcastTurn(state)
  }

  /** 进入投票阶段 */
  private enterVote(state: SessionRuntime): void {
    if (state.finished) return
    state.phase = 'vote'
    state.settled = false
    state.votes = new Map()
    state.deadlineAt = Date.now() + VOTE_SECONDS * 1000
    this.clearTimer(state)
    state.timer = setTimeout(() => {
      state.timer = null
      this.tallyVotes(state)
    }, VOTE_SECONDS * 1000)

    const alive = this.aliveKeys(state)
    this.emit(state.sessionId, 'undercover.vote_start', viewer => ({
      round: state.roundNo,
      seconds: VOTE_SECONDS,
      alivePlayers: alive.map(k => ({
        id: this.vid(k, viewer),
        name: this.nameOf(state, k),
      })),
    }))
  }

  /** 计票并揭晓出局者（服务端权威） */
  private tallyVotes(state: SessionRuntime): void {
    if (state.finished || state.phase !== 'vote' || state.settled) return
    state.settled = true
    this.clearTimer(state)
    state.phase = 'reveal'

    const alive = this.aliveKeys(state)
    // 计票：目标 → 票数
    const tally = new Map<string, number>()
    for (const target of state.votes.values()) {
      tally.set(target, (tally.get(target) || 0) + 1)
    }
    // 得票最多者（平票 → 平安夜无人出局）
    let maxVotes = 0
    let topKeys: string[] = []
    for (const [k, v] of tally) {
      if (v > maxVotes) {
        maxVotes = v
        topKeys = [k]
      } else if (v === maxVotes) {
        topKeys.push(k)
      }
    }
    const outKey = topKeys.length === 1 && maxVotes > 0 ? topKeys[0] : ''
    const outPlayer = outKey ? state.players.get(outKey) : null
    if (outPlayer) outPlayer.alive = false

    const votesList = alive.map(k => ({
      id: k,
      votes: tally.get(k) || 0,
    }))

    // 回合明细写档 PartyRound（fire-and-forget）
    const dump = {
      round: state.roundNo,
      civWord: state.civWord,
      spyWord: state.spyWord,
      theme: state.theme,
      out: outKey ? { id: outKey, name: outPlayer?.name, role: outPlayer?.role } : null,
      votes: votesList,
    }
    const jsonData = JSON.parse(JSON.stringify(dump)) as Prisma.InputJsonValue
    this.prisma.client.partyRound
      .upsert({
        where: { sessionId_roundNo: { sessionId: state.sessionId, roundNo: state.roundNo } },
        create: { id: genId(), sessionId: state.sessionId, roundNo: state.roundNo, data: jsonData },
        update: { data: jsonData },
      })
      .catch(() => {})

    // 揭晓广播（出局者身份公开；其余人身份仍隐藏至 end）
    this.emit(state.sessionId, 'undercover.reveal', viewer => ({
      round: state.roundNo,
      outId: outKey ? this.vid(outKey, viewer) : '',
      outName: outPlayer?.name || '',
      outRole: outPlayer?.role || '',
      tie: !outKey,
      votes: votesList.map(v => ({ id: this.vid(v.id, viewer), votes: v.votes })),
    }))

    // 胜负判定
    const aliveAfter = this.aliveKeys(state)
    const aliveSpy = aliveAfter.filter(k => state.players.get(k)?.role === 'spy')
    let winner: 'civ' | 'spy' | null = null
    if (aliveSpy.length === 0) winner = 'civ'
    else if (aliveAfter.length <= 2) winner = 'spy'

    // 揭晓停留后：终局 或 下一轮
    state.timer = setTimeout(() => {
      state.timer = null
      if (state.finished) return
      if (winner) {
        this.finish(state, winner)
      } else {
        // 下一轮：重新按存活者排序描述，重新选词对
        state.roundNo += 1
        const next = pickUndercoverPair({
          themes: state.theme ? [state.theme] : undefined,
          level: state.level,
          exclude: state.usedCivs,
        })
        if (next && next.civ && next.civ !== next.spy) {
          state.civWord = next.civ
          state.spyWord = next.spy
          state.theme = next.theme
          state.level = next.level
          state.usedCivs.push(next.civ)
          // 更新存活玩家的词
          for (const k of aliveAfter) {
            const p = state.players.get(k)
            if (p) p.word = p.role === 'spy' ? state.spyWord : state.civWord
          }
          // 新一轮发词（每人拿新词）
          this.emit(state.sessionId, 'undercover.deal', viewer => {
            const me = state.players.get(viewer)
            return {
              round: state.roundNo,
              myRole: me ? me.role : 'observer',
              myWord: me ? me.word : '',
              spyCount: spyCountOf(aliveAfter.length),
              players: aliveAfter.map(k => ({
                id: this.vid(k, viewer),
                name: this.nameOf(state, k),
                alive: true,
              })),
            }
          })
        }
        state.orderKeys = aliveAfter
        this.enterDescribe(state)
      }
    }, REVEAL_HOLD_MS)
  }

  /** 终局：明牌 + 胜负 + gameover + 转 SETTLING */
  private finish(state: SessionRuntime, winner: 'civ' | 'spy'): void {
    if (state.finished) return
    state.finished = true
    state.phase = 'end'
    this.clearTimer(state)

    const allPlayers = state.orderKeys
      .map(k => state.players.get(k))
      .filter((p): p is UcPlayer => !!p)
    const rows = allPlayers.map(p => ({ id: p.key, name: p.name, role: p.role, alive: p.alive }))
    // MVP：胜方最后存活者为 MVP（无积分体系）
    const winnerSide = winner === 'civ' ? 'civ' : 'spy'
    const mvp = [...allPlayers].reverse().find(p => p.role === winnerSide && p.alive) || allPlayers[0]

    this.emit(state.sessionId, 'undercover.end', viewer => {
      const me = state.players.get(viewer)
      return {
        winner,
        civWord: state.civWord,
        spyWord: state.spyWord,
        theme: state.theme,
        myRole: me ? me.role : 'observer',
        players: rows.map(r => ({
          id: this.vid(r.id, viewer),
          name: r.name,
          role: r.role,
          alive: r.alive,
        })),
        mvpId: mvp ? this.vid(mvp.key, viewer) : '',
        mvpName: mvp?.name || '',
        roundsPlayed: state.roundNo,
      }
    })

    // 通用 gameover 信号（与 draw 策略一致，便于结算链路复用）
    this.emit(state.sessionId, 'gameover', viewer => ({
      winner,
      roundsPlayed: state.roundNo,
      mvpId: mvp ? this.vid(mvp.key, viewer) : '',
    }))

    this.states.delete(state.sessionId)
    this.prisma.client.partySession
      .update({ where: { id: state.sessionId }, data: { status: 'SETTLING' } })
      .catch(() => {})
  }

  /* ---------- GameStrategy: WS 事件处理 ---------- */

  async handleWs(event: GameWsEvent): Promise<void> {
    const state = this.states.get(event.sessionId)
    if (!state || state.finished) return

    switch (event.type) {
      case 'undercover.describe': {
        if (state.phase !== 'describe' || state.settled) return
        const alive = this.aliveKeys(state)
        const speakerKey = alive[state.describeIndex]
        if (!speakerKey || event.viewerKey !== speakerKey) return // 仅当前描述者可发
        const text = String(event.data.text || '').trim()
        if (!text || text.length > TEXT_MAX) return

        // 内容安全（小游戏 mg 凭证）；命中拦截不广播，给全房一条系统提示
        const safe = await this.contentService.msgSecCheck(text, 'undercover', 'mg')
        if (!safe.pass) {
          this.emit(state.sessionId, 'undercover.system', () => ({
            text: '本条描述含敏感词，已被拦截',
          }))
          return
        }
        const speakerName = this.nameOf(state, speakerKey)
        this.emit(state.sessionId, 'undercover.described', viewer => ({
          round: state.roundNo,
          byId: this.vid(speakerKey, viewer),
          byName: speakerName,
          text,
        }))
        this.advanceDescribe(state)
        return
      }
      case 'undercover.quick': {
        // 快捷气泡：直通广播（无敏感词风险，跳过 msgSecCheck 以保低延迟）
        if (state.phase !== 'describe' || state.settled) return
        const alive = this.aliveKeys(state)
        const speakerKey = alive[state.describeIndex]
        if (!speakerKey || event.viewerKey !== speakerKey) return
        const idx = Number(event.data.idx)
        if (!Number.isFinite(idx) || idx < 0 || idx > 9) return
        const speakerName = this.nameOf(state, speakerKey)
        this.emit(state.sessionId, 'undercover.described', viewer => ({
          round: state.roundNo,
          byId: this.vid(speakerKey, viewer),
          byName: speakerName,
          text: '',
          quick: idx,
        }))
        this.advanceDescribe(state)
        return
      }
      case 'undercover.vote': {
        if (state.phase !== 'vote' || state.settled) return
        if (state.votes.has(event.viewerKey)) return // 每人仅 1 票
        const alive = this.aliveKeys(state)
        // targetId 还原：客户端视角里自己是 'u_me'，其余是 clientKey
        const rawTarget = String(event.data.targetId || '').trim()
        const targetKey = rawTarget === 'u_me' ? event.viewerKey : rawTarget
        if (!targetKey || targetKey === event.viewerKey) return // 不可投自己
        if (!alive.includes(targetKey)) return // 必须投存活玩家
        state.votes.set(event.viewerKey, targetKey)
        this.emit(state.sessionId, 'undercover.voted', viewer => ({
          round: state.roundNo,
          byId: this.vid(event.viewerKey, viewer),
          votesCount: state.votes.size,
          total: alive.length,
        }))
        // 全员投完 → 提前计票
        if (state.votes.size >= alive.length) {
          this.tallyVotes(state)
        }
        return
      }
      default:
        return
    }
  }

  /* ---------- GameStrategy: 消息合规校验（格式层；内容安全在 handleWs 异步执行） ---------- */

  validate(event: GameWsEvent): void {
    switch (event.type) {
      case 'undercover.describe': {
        const text = String(event.data.text || '').trim()
        if (!text) throw new Error('undercover.describe 缺少 text')
        if (text.length > TEXT_MAX) throw new Error('undercover.describe text 过长')
        return
      }
      case 'undercover.quick': {
        const idx = Number(event.data.idx)
        if (!Number.isFinite(idx) || idx < 0 || idx > 9) throw new Error('undercover.quick idx 非法')
        return
      }
      case 'undercover.vote': {
        if (!event.data.targetId) throw new Error('undercover.vote 缺少 targetId')
        return
      }
      default:
        throw new Error('非 undercover 策略事件：' + event.type)
    }
  }

  /* ---------- GameStrategy: 强制结算钩子（房主提前关闭等） ---------- */

  async settleRound(sessionId: string, reason: string): Promise<void> {
    const state = this.states.get(sessionId)
    if (!state || state.finished) return
    // 强制结束：按当前存活局面判定，若无卧底已出则默认平民胜（房主中止）
    const aliveSpy = this.aliveKeys(state).filter(k => state.players.get(k)?.role === 'spy')
    this.finish(state, aliveSpy.length === 0 ? 'civ' : 'spy')
  }

  /* ---------- GameStrategy: 新成员入频道回放（观战快照） ---------- */

  onMemberJoined(sessionId: string, member: WsMember): void {
    const state = this.states.get(sessionId)
    if (!state || state.finished) return
    const alive = this.aliveKeys(state)
    const seconds = Math.max(0, Math.ceil((state.deadlineAt - Date.now()) / 1000))
    const payload = {
      round: state.roundNo,
      phase: state.phase,
      seconds,
      myRole: 'observer',
      players: alive.map(k => ({
        id: this.vid(k, member.clientKey),
        name: this.nameOf(state, k),
        alive: true,
      })),
    }
    try {
      if (member.socket.readyState === member.socket.OPEN) {
        member.socket.send(partyEnvelope(channelOf(sessionId), 'undercover.replay', payload))
      }
    } catch {
      /* 回放失败静默 */
    }
  }

  /* ---------- GameStrategy: 会话清理 ---------- */

  cleanup(sessionId: string): void {
    const state = this.states.get(sessionId)
    if (!state) return
    this.clearTimer(state)
    this.states.delete(sessionId)
  }
}
