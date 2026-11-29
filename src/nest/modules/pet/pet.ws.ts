/**
 * 宠物域 WS 推送（复用 /ws?channel=... 频道房间）
 * - 用户频道 pet.user.<userId>
 * - 对局频道 pet.gomoku.<matchId>
 * 信封与 party 一致：{ ns, channelId, type, data, ts }
 */
import { broadcastChannel } from '../../../public/ws/ws-hub'

export function petEnvelope(channelId: string, type: string, data: unknown): string {
  return JSON.stringify({ ns: 'pet', channelId, type, data, ts: Date.now() })
}

export function userChannel(userId: bigint | string | number): string {
  return 'pet.user.' + String(userId)
}

export function matchChannel(matchId: string): string {
  return 'pet.gomoku.' + matchId
}

export function pushUser(userId: bigint | string | number, type: string, data: unknown): number {
  const channelId = userChannel(userId)
  return broadcastChannel(channelId, () => petEnvelope(channelId, type, data))
}

export function pushMatch(matchId: string, type: string, data: unknown): number {
  const channelId = matchChannel(matchId)
  return broadcastChannel(channelId, () => petEnvelope(channelId, type, data))
}
