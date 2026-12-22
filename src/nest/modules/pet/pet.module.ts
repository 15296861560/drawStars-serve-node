/**
 * 星旅萌宠模块（PRD v1.0）
 * 小程序 REST /api/pet/* + Admin /api/pet/admin/* + 定时任务 + WS 频道推送
 */
import { Module } from '@nestjs/common'
import { LogsModule } from '../logs/logs.module'
import { PetController } from './pet.controller'
import { PetService } from './pet.service'
import { PetCoreService } from './pet.core.service'
import { PetFriendController } from './pet.friend.controller'
import { PetFriendService } from './pet.friend.service'
import { PetVisitController } from './pet.visit.controller'
import { PetVisitService } from './pet.visit.service'
import { PetTravelController } from './pet.travel.controller'
import { PetTravelService } from './pet.travel.service'
import { PetWalletController } from './pet.wallet.controller'
import { PetWalletService } from './pet.wallet.service'
import { PetGomokuController } from './pet.gomoku.controller'
import { PetGomokuService } from './pet.gomoku.service'
import { PetSkinController } from './pet.skin.controller'
import { PetSkinService } from './pet.skin.service'
import { PetAdminController } from './pet.admin.controller'
import { PetAdminService } from './pet.admin.service'
import { PetSchedulerService } from './pet.scheduler.service'
import { PetNotificationController } from './pet.notification.controller'
import { PetNotificationService } from './pet.notification.service'

@Module({
  imports: [LogsModule],
  controllers: [
    PetController,
    PetFriendController,
    PetVisitController,
    PetTravelController,
    PetWalletController,
    PetGomokuController,
    PetNotificationController,
    PetSkinController,
    PetAdminController,
  ],
  providers: [
    PetCoreService,
    PetService,
    PetFriendService,
    PetVisitService,
    PetTravelService,
    PetWalletService,
    PetGomokuService,
    PetNotificationService,
    PetSkinService,
    PetAdminService,
    PetSchedulerService,
  ],
})
export class PetModule {}
