/**
 * 趣局模块：auth 登录（0 号端点）+ 18 端点
 * （session #1-8 / games #9-12 / profile #17-18 / tasks #19-21 / rank #22；wish #13-16 已下线勿恢复）
 * + Admin 域（PRD 7.1.4：questions/wordbank/themes/game-config/sessions/stats/reports）
 * + 生命周期清理（PartyCleanupService：@Cron 每 5 分钟扫三条自动销毁规则）
 * - 无额外 imports：PrismaModule @Global、data 复制件为纯函数数据源
 * - PartyAuthService / TasksService / RankService 依赖 PartyProfileService（先声明）
 */
import { Module } from '@nestjs/common'
import { PartyAuthController } from './party.auth.controller'
import { PartyAuthService } from './party.auth.service'
import { PartyAdminController } from './party.admin.controller'
import { PartyAdminService } from './party.admin.service'
import { PartyCleanupService } from './party.cleanup.service'
import { PartyContentController } from './party.content.controller'
import { PartyContentService } from './party.content.service'
import { PartyGamesController } from './party.games.controller'
import { PartyGamesService } from './party.games.service'
import { PartyGameService } from './games/party.game.service'
import { PartyProfileController } from './party.profile.controller'
import { PartyProfileService } from './party.profile.service'
import { PartyRankController } from './party.rank.controller'
import { PartyRankService } from './party.rank.service'
import { PartySessionController } from './party.session.controller'
import { PartySessionService } from './party.session.service'
import { PartyTasksController } from './party.tasks.controller'
import { PartyTasksService } from './party.tasks.service'

@Module({
  controllers: [
    PartyAuthController,
    PartySessionController,
    PartyGamesController,
    PartyProfileController,
    PartyTasksController,
    PartyRankController,
    PartyAdminController,
    PartyContentController,
  ],
  providers: [
    PartyProfileService, // SessionService / PartyAuthService / Tasks / Rank 依赖（先声明）
    PartyGameService, // WS 编排 + 策略注册（SessionService 依赖，先声明）
    PartySessionService,
    PartyGamesService,
    PartyTasksService, // 任务中心（端点 #19-21：bump 记账 / claim 事务入账）
    PartyRankService, // 星光总榜（端点 #22）
    PartyAdminService,
    PartyContentService, // UGC 治理：msgSecCheck + 举报
    PartyAuthService,
    PartyCleanupService, // 生命周期自动清理（@Cron 每 5 分钟扫 R1/R2/R3 规则）
  ],
})
export class PartyModule {}
