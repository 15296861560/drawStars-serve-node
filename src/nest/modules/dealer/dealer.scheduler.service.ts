/**
 * 发牌助手定时任务：每 10 分钟清理过期房间
 * - 无在线活动超过 room_idle_close_hours（默认 2h）或创建超过 room_max_age_hours（默认 24h）
 * - dealt 中的房间按流局处理（退回投注、不计分）后关闭
 */
import { Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { DealerRoomService } from './dealer.room.service'

@Injectable()
export class DealerSchedulerService {
  private readonly logger = new Logger(DealerSchedulerService.name)

  constructor(private readonly rooms: DealerRoomService) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async cleanupStaleRooms() {
    try {
      const res = await this.rooms.cleanupStaleRooms()
      if (res.cleaned > 0) this.logger.log(`dealer stale rooms cleaned: ${res.cleaned}`)
    } catch (err) {
      this.logger.warn(`dealer cleanup failed: ${err instanceof Error ? err.message : err}`)
    }
  }
}
