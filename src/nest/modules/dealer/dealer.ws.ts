/**
 * 发牌助手 WS 推送（复用 /ws?channel=... 频道房间）
 * - 房间频道 dealer.room.{roomId}
 * - 信封 { ns: 'dealer.room', channelId, type, data, ts }
 * - 仅下行广播；写操作全部走 REST，身份数据永不出现在广播载荷中
 */
import { broadcastChannel } from '../../../public/ws/ws-hub'

export function roomChannel(roomId: string): string {
  return 'dealer.room.' + roomId
}

export function dealerEnvelope(channelId: string, type: string, data: unknown): string {
  return JSON.stringify({ ns: 'dealer.room', channelId, type, data, ts: Date.now() })
}

export function pushRoom(roomId: string, type: string, data: unknown): number {
  if (!roomId) return 0
  const channelId = roomChannel(roomId)
  return broadcastChannel(channelId, () => dealerEnvelope(channelId, type, data))
}
