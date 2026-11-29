/**
 * 趣局房间生命周期自动清理服务（性能回收）
 * - 每 5 分钟扫一轮，按三条规则关闭过期会话，避免大量等待中房间积灰
 * - 三条规则独立触发，取"先到先关"的自然顺序：
 *   R3 allOfflineAt + 10min  → 全员离线超 10 分钟
 *   R1 WAITING 30min solo    → 等待中超 30 分钟且只有 1 人
 *   R2 2h max + 10min idle   → 存活超 2 小时且 10 分钟内无流水
 * - 只触达状态 ∈ {WAITING, PLAYING, SETTLING} 的会话；CLOSED 不再处理
 * - 关闭路径复用 PartySessionService.closeSession（建纪念卡 + 广播 session.close + 清策略缓存）
 */
import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import type { PartySession } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { PartySessionService } from './party.session.service'

const SOLO_WAIT_TIMEOUT_MS = 30 * 60 * 1000 // 30min
const MAX_LIFETIME_MS = 2 * 60 * 60 * 1000 // 2h
const IDLE_AFTER_LIFETIME_MS = 10 * 60 * 1000 // 10min
const ALL_OFFLINE_TIMEOUT_MS = 10 * 60 * 1000 // 10min

const BATCH_SIZE = 200

@Injectable()
export class PartyCleanupService {
  private readonly logger = new Logger(PartyCleanupService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessionService: PartySessionService
  ) {}

  /** 每 5 分钟执行一轮清理（cron: 秒 分 时 日 月 周） */
  @Cron('0 */5 * * * *')
  async run(): Promise<void> {
    const started = Date.now()
    let closed = 0
    try {
      // R3 先处理：全员离线最紧急，无论 WAITING/PLAYING 都要收
      closed += await this.closeAllOffline()
      // R1 再处理：WAITING 单人 30min
      closed += await this.closeSoloWaiting()
      // R2 最后：存活 2h + 10min 无流水（PLAYING 游戏中活跃的自然免过）
      closed += await this.closeMaxLifetime()
    } catch (err) {
      this.logger.error('[cleanup] 清理执行异常：', err)
    }
    const cost = Date.now() - started
    if (closed > 0 || cost > 1000) {
      this.logger.log(`[cleanup] 本轮关闭 ${closed} 个会话，耗时 ${cost}ms`)
    }
  }

  /* ---------- R3：全员离线 10 分钟 ---------- */
  private async closeAllOffline(): Promise<number> {
    const cutoff = new Date(Date.now() - ALL_OFFLINE_TIMEOUT_MS)
    const sessions = await this.prisma.client.partySession.findMany({
      where: {
        status: { in: ['WAITING', 'PLAYING', 'SETTLING'] },
        allOfflineAt: { not: null, lte: cutoff },
      },
      take: BATCH_SIZE,
    })
    return this.closeBatch(sessions, 'all_offline_10min')
  }

  /* ---------- R1：WAITING 单人 30 分钟 ---------- */
  private async closeSoloWaiting(): Promise<number> {
    const cutoff = new Date(Date.now() - SOLO_WAIT_TIMEOUT_MS)
    const sessions = await this.prisma.client.partySession.findMany({
      where: {
        status: 'WAITING',
        createdAt: { lte: cutoff },
      },
      include: {
        _count: { select: { players: true } },
      },
      take: BATCH_SIZE,
    })
    const solo = sessions.filter(s => (s as any)._count?.players === 1)
    return this.closeBatch(solo, 'waiting_solo_30min')
  }

  /* ---------- R2：最大存活 2h + 10min 无流水 ---------- */
  private async closeMaxLifetime(): Promise<number> {
    const lifeCutoff = new Date(Date.now() - MAX_LIFETIME_MS)
    const idleCutoff = new Date(Date.now() - IDLE_AFTER_LIFETIME_MS)
    const sessions = await this.prisma.client.partySession.findMany({
      where: {
        status: { in: ['WAITING', 'PLAYING', 'SETTLING'] },
        createdAt: { lte: lifeCutoff },
        // lastActivityAt 非空且早于 idleCutoff → 10 分钟无活动
        // lastActivityAt 为空 → 保守判定为"空闲"（从未产生过任何流水）
        OR: [
          { lastActivityAt: { not: null, lte: idleCutoff } },
          { lastActivityAt: null },
        ],
      },
      take: BATCH_SIZE,
    })
    return this.closeBatch(sessions, 'max_lifetime_2h_idle_10min')
  }

  /* ---------- 批处理关闭 ---------- */
  private async closeBatch(sessions: PartySession[], reason: string): Promise<number> {
    let closed = 0
    for (const s of sessions) {
      try {
        // 先 double-check 状态（可能上一轮已经关掉 / 有玩家刚重连）
        const fresh = await this.prisma.client.partySession.findUnique({
          where: { id: s.id },
          select: { status: true, allOfflineAt: true, lastActivityAt: true },
        })
        if (!fresh || fresh.status === 'CLOSED') continue
        // R3 二次校验：allOfflineAt 必须仍然有效（玩家可能重新上线了）
        if (reason === 'all_offline_10min' && !fresh.allOfflineAt) continue

        await this.sessionService.closeSession(s.id, reason)
        closed++
        this.logger.log(
          `[cleanup] 关闭 session=${s.id} reason=${reason} status=${fresh.status} created=${s.createdAt.toISOString()}`,
        )
      } catch (err) {
        this.logger.error(`[cleanup] 关闭 session=${s.id} 失败：`, err)
      }
    }
    return closed
  }
}
