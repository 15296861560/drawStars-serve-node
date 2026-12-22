/**
 * 站内通知：宠友互动事件 / 五子棋邀请（运营公告仍走 /api/notice/list）
 * - 五子棋邀请通知与对局状态联动：对局已结束/已取消/超过 30 分钟自动失效并标记已读
 */
import { Injectable } from '@nestjs/common'
import { PetCoreService } from './pet.core.service'

const INVITE_TTL_MS = 30 * 60 * 1000

@Injectable()
export class PetNotificationService {
  constructor(private readonly core: PetCoreService) {}

  async list(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const rows = await this.core.db.petNotification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 40,
    })

    const inviteMatchIds = rows
      .filter(r => r.type === 'gomoku_invite' && !r.readAt)
      .map(r => String(((r.payloadJson || {}) as Record<string, unknown>).matchId || ''))
      .filter(Boolean)
    const matches = inviteMatchIds.length
      ? await this.core.db.petGomokuMatch.findMany({ where: { id: { in: inviteMatchIds } } })
      : []
    const matchMap = new Map(matches.map(m => [m.id, m]))

    const staleIds: string[] = []
    const list: Array<Record<string, unknown>> = []
    for (const r of rows) {
      if (r.type === 'gomoku_invite' && !r.readAt) {
        const payload = (r.payloadJson || {}) as Record<string, unknown>
        const matchId = String(payload.matchId || '')
        const m = matchMap.get(matchId)
        const active =
          m &&
          m.status === 'waiting' &&
          m.whiteUserId === userId &&
          Date.now() - new Date(m.createdAt).getTime() <= INVITE_TTL_MS
        if (!active) {
          staleIds.push(r.id)
          continue
        }
      }
      list.push({
        id: r.id,
        type: r.type,
        title: r.title,
        content: r.content || '',
        payload: r.payloadJson || null,
        read: Boolean(r.readAt),
        createdAt: r.createdAt,
      })
    }
    if (staleIds.length) {
      await this.core.db.petNotification.updateMany({
        where: { id: { in: staleIds } },
        data: { readAt: new Date() },
      })
    }
    return {
      list,
      unreadCount: list.filter(item => !item.read).length,
    }
  }

  async read(auth: Record<string, unknown>, id: string) {
    const userId = this.core.uidOf(auth)
    if (!/^[a-z0-9]{8,64}$/i.test(String(id || ''))) return { ok: false }
    await this.core.db.petNotification.updateMany({
      where: { id, userId },
      data: { readAt: new Date() },
    })
    return { ok: true }
  }
}
