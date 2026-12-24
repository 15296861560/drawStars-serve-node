/**
 * 发牌助手模块（PRD v1.0）
 * - 小程序 REST /api/dealer/*（目录 / 房间 / 身份 / 投注 / 结算 / 记录 / 规则）
 * - PC 管理端 /api/dealer/admin/*（x-admin-key）
 * - 启动幂等种子（内置版型 / 身份库 / 规则文档 / 配置）+ 过期房间定时清理
 * - WS 推送：dealer.room.{roomId} 频道（dealer.ws.ts）
 */
import { Module } from '@nestjs/common'
import { DealerAdminController } from './dealer.admin.controller'
import { DealerAdminService } from './dealer.admin.service'
import { DealerCatalogService } from './dealer.catalog.service'
import { DealerController } from './dealer.controller'
import { DealerRoomService } from './dealer.room.service'
import { DealerSchedulerService } from './dealer.scheduler.service'

@Module({
  controllers: [DealerController, DealerAdminController],
  providers: [
    DealerCatalogService,
    DealerRoomService,
    DealerAdminService,
    DealerSchedulerService,
  ],
})
export class DealerModule {}
