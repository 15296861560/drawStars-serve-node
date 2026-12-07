/**
 * party 游戏编排服务：WS 网关 + 策略注册与路由 + 会话元数据 TTL 缓存 + 生命周期埋点
 * - 实现 PartyWsGateway（main.ts bootstrap 后经 party-ws-bridge 静态插槽绑定到 wsServer）
 * - draw.delta 高频消息走 3s TTL 会话缓存，防每条查库（PRD 8.1 WS p95 ≤150ms）
 * - 事件投递链：wsServer 信封解析 → bridge → 本路由 → strategy.validate（不合规丢弃，PRD 8.4）→ strategy.handleWs
 * - 生命周期挂接：session.service hostAction('start') → onSessionStart；hostAction('close') → onSessionClose
 * - 活动埋点：WS 上行 → session.lastActivityAt；WS 连接 → player.online=true，清除 allOfflineAt；
 *              WS 断开 → player.online=false，若全部离线则设置 session.allOfflineAt
 */
import { Injectable } from '@nestjs/common'
import type { PartySession, PartySessionPlayer } from '@prisma/client'
import { PrismaService } from '../../../prisma/prisma.service'
import type { PartyWsGateway, PartyWsEnvelope } from '../../../../public/ws/party-ws-bridge'
import type { WsMember } from '../../../../public/ws/ws-hub'
import { sessionIdOf } from '../party.util'
import { DrawStrategy } from './draw.strategy'
import { LadyStrategy } from './lady.strategy'
import { BluffStrategy } from './bluff.strategy'
import { DiceStrategy } from './dice.strategy'
import { TodStrategy } from './tod.strategy'
import { UndercoverStrategy } from './undercover.strategy'
import { GAME_STRATEGIES, registerGameStrategy } from './party.strategy'
import type { GameWsEvent } from './party.strategy'
import { PartyContentService } from '../party.content.service'

const SESSION_CACHE_TTL_MS = 3000
const SESSION_CACHE_CAP = 200

/** WS 活动节流：高频 draw.delta 每秒最多刷一次 lastActivityAt */
const ACTIVITY_THROTTLE_MS = 1000

interface SessionMeta {
  status: string
  gameType: string
}

@Injectable()
export class PartyGameService implements PartyWsGateway {
  /** sessionId → 元数据快照（3s TTL + FIFO 容量保护） */
  private readonly sessionCache = new Map<string, { meta: SessionMeta; at: number }>()
  /** sessionId → 上次 WS 活动刷库时间戳（节流） */
  private readonly lastActivityFlush = new Map<string, number>()

  constructor(
    private readonly prisma: PrismaService,
    private readonly contentService: PartyContentService,
  ) {
    // 运行时注册策略实例（REGISTRY 顶层仅定义 Map，规避模块顶层求值时序）
    registerGameStrategy('draw', new DrawStrategy(prisma))
    // 闲桌派对 · 派对卧底：服务端权威状态机，描述文本走 mg 凭证内容安全
    registerGameStrategy('undercover', new UndercoverStrategy(prisma, contentService))
    // tod：无服务端状态机的事件直通广播（pick / answer 注入 viewerKey 后原样回频道）
    registerGameStrategy('tod', new TodStrategy())
    // lady / bluff / dice：同范式事件直通（各自轻校验，注入 actorId 后回频道）
    registerGameStrategy('lady', new LadyStrategy())
    registerGameStrategy('bluff', new BluffStrategy())
    registerGameStrategy('dice', new DiceStrategy())
  }

  /* ---------- 会话元数据（高频路径缓存） ---------- */

  private async sessionMetaOf(sessionId: string): Promise<SessionMeta | null> {
    const cached = this.sessionCache.get(sessionId)
    if (cached && Date.now() - cached.at < SESSION_CACHE_TTL_MS) return cached.meta
    const session = await this.prisma.client.partySession.findUnique({
      where: { id: sessionId },
      select: { status: true, gameType: true },
    })
    if (!session) return null
    const meta: SessionMeta = { status: session.status, gameType: session.gameType }
    this.sessionCache.set(sessionId, { meta, at: Date.now() })
    while (this.sessionCache.size > SESSION_CACHE_CAP) {
      const oldest = this.sessionCache.keys().next().value
      if (oldest === undefined) break
      this.sessionCache.delete(oldest)
    }
    return meta
  }

  /* ---------- 活动埋点：WS 上行 → lastActivityAt（节流，每 session 每秒最多一次） ---------- */
  private async flushActivity(sessionId: string): Promise<void> {
    const now = Date.now()
    const last = this.lastActivityFlush.get(sessionId) || 0
    if (now - last < ACTIVITY_THROTTLE_MS) return
    this.lastActivityFlush.set(sessionId, now)
    try {
      await this.prisma.client.partySession.updateMany({
        where: { id: sessionId, status: { in: ['WAITING', 'PLAYING', 'SETTLING'] } },
        data: { lastActivityAt: new Date(now) },
      })
    } catch {
      /* 埋点失败静默，不阻塞策略域处理 */
    }
  }

  /* ---------- PartyWsGateway：频道新成员（回放钩子 + online=true + 清 allOfflineAt） ---------- */

  onMemberJoined(member: WsMember): void {
    const sessionId = sessionIdOf(member.channelId)
    if (!sessionId) return
    // 玩家上线 → online=true，清 allOfflineAt（任一玩家在线，allOfflineAt 即失效）
    void this.prisma.client.partySessionPlayer
      .updateMany({
        where: { sessionId, clientKey: member.clientKey },
        data: { online: true },
      })
      .then(async res => {
        if (res.count > 0) {
          await this.prisma.client.partySession.updateMany({
            where: { id: sessionId, allOfflineAt: { not: null } },
            data: { allOfflineAt: null },
          })
        }
      })
      .catch(() => {})
    // 刷 lastActivityAt（轻量，节流已内建）
    void this.flushActivity(sessionId)
    void this.sessionMetaOf(sessionId)
      .then(meta => {
        if (!meta || meta.status !== 'PLAYING') return
        GAME_STRATEGIES.get(meta.gameType)?.onMemberJoined?.(sessionId, member)
      })
      .catch(() => {})
  }

  /* ---------- PartyWsGateway：成员离频道（online=false + 全离线则置 allOfflineAt） ---------- */

  onMemberLeft(member: WsMember): void {
    const sessionId = sessionIdOf(member.channelId)
    if (!sessionId) return
    void this.prisma.client.$transaction(async tx => {
      // 1) 置 offline
      await tx.partySessionPlayer.updateMany({
        where: { sessionId, clientKey: member.clientKey },
        data: { online: false },
      })
      // 2) 若所有玩家都 offline（且仍有玩家行存在）→ 记录 allOfflineAt
      const remaining = await tx.partySessionPlayer.count({
        where: { sessionId, online: true },
      })
      if (remaining === 0) {
        const playerCount = await tx.partySessionPlayer.count({ where: { sessionId } })
        if (playerCount > 0) {
          await tx.partySession.updateMany({
            where: { id: sessionId, status: { in: ['WAITING', 'PLAYING', 'SETTLING'] } },
            data: { allOfflineAt: new Date() },
          })
        }
      }
    }).catch(() => {})
  }

  /* ---------- PartyWsGateway：成员消息（策略域事件路由 + 活动埋点） ---------- */

  onMemberMessage(member: WsMember, envelope: PartyWsEnvelope): void {
    const sessionId = sessionIdOf(member.channelId)
    if (!sessionId) return
    // 任何上行（含 me_ping 以外的信封）都视为流水，刷 lastActivityAt
    void this.flushActivity(sessionId)
    const event: GameWsEvent = {
      sessionId,
      viewerKey: member.clientKey,
      type: String(envelope.type || ''),
      data:
        envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data)
          ? (envelope.data as Record<string, unknown>)
          : {},
    }
    // 诊断日志：recv=网关已收到上行；drop*=拒收原因。draw.delta 高频（每笔迹一条）
    // 仅记异常分支防刷屏，其余真人动作每条一条
    if (event.type !== 'draw.delta') {
      console.log(`[ws] recv ${event.type} | client=${member.clientKey} | session=${sessionId}`)
    }
    void this.sessionMetaOf(sessionId)
      .then(async meta => {
        if (!meta || meta.status !== 'PLAYING') {
          console.warn(
            `[ws] drop ${event.type} | client=${member.clientKey} | 会话状态=${meta ? meta.status : '不存在'}`,
          )
          return
        }
        const strategy = GAME_STRATEGIES.get(meta.gameType)
        if (!strategy) {
          console.warn(`[ws] drop ${event.type} | client=${member.clientKey} | 无 ${meta.gameType} 策略`)
          return
        }
        try {
          strategy.validate(event) // PRD 8.4：不合规直接丢弃
        } catch (err) {
          console.warn(
            `[ws] drop ${event.type} | client=${member.clientKey} | 校验拒收：${(err as Error).message}`,
          )
          return
        }
        await strategy.handleWs(event)
      })
      .catch(err => console.error(`[ws] handle ${event.type} 异常：`, err))
  }

  /* ---------- 会话生命周期钩子（session.service start / close 挂接） ---------- */

  /** 开局编排（hostAction start 已置 PLAYING 后调用） */
  async onSessionStart(session: PartySession, players: PartySessionPlayer[]): Promise<void> {
    // 状态刚翻转：立即失效缓存，防止 3s TTL 内旧 WAITING 快照拦下首批事件
    this.sessionCache.delete(session.id)
    // 开局视为强烈活动信号 → 重置 lastActivityAt / allOfflineAt
    await this.prisma.client.partySession.updateMany({
      where: { id: session.id },
      data: { lastActivityAt: new Date(), allOfflineAt: null },
    })
    const strategy = GAME_STRATEGIES.get(session.gameType)
    if (!strategy) return
    try {
      await strategy.initRound(session, players)
    } catch {
      /* 开局编排失败静默，不阻 start 响应（策略内部自带状态兜底） */
    }
  }

  /** 会话关闭：清空全部策略运行时 + 元数据缓存 + 活动节流缓存 */
  onSessionClose(sessionId: string): void {
    for (const strategy of GAME_STRATEGIES.values()) strategy.cleanup?.(sessionId)
    this.sessionCache.delete(sessionId)
    this.lastActivityFlush.delete(sessionId)
  }
}
