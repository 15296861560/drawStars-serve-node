import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { ScheduleModule } from '@nestjs/schedule'
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo'
import { GraphQLModule } from '@nestjs/graphql'
import { join } from 'path'
import { PrismaModule } from './prisma/prisma.module'
import { AuthModule } from './modules/auth/auth.module'
import { UsersModule } from './modules/users/users.module'
import { MysqlModule } from './modules/mysql/mysql.module'
import { MiscModule } from './modules/misc/misc.module'
import { AiAssistantModule } from './modules/ai-assistant/ai-assistant.module'
import { LogsModule } from './modules/logs/logs.module'
import { AnalyticsModule } from './modules/analytics/analytics.module'
import { RbacModule } from './modules/rbac/rbac.module'
import { PointsModule } from './modules/points/points.module'
import { TaskModule } from './modules/task/task.module'
import { SurveyModule } from './modules/survey/survey.module'
import { MobileModule } from './modules/mobile/mobile.module'
import { ImModule } from './modules/im/im.module'
import { WorkflowModule } from './modules/workflow/workflow.module'
import { PartyModule } from './modules/party/party.module'
import { AssessmentModule } from './modules/assessment/assessment.module'
import { PetModule } from './modules/pet/pet.module'
import { DealerModule } from './modules/dealer/dealer.module'
import { AuthGuard } from './common/guards/auth.guard'
import { LoggingInterceptor } from './common/interceptors/logging.interceptor'
import { ResponseInterceptor } from './common/interceptors/response.interceptor'

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: join(process.cwd(), 'schema.gql'),
      playground: true,
      path: '/graphql'
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
    MysqlModule,
    MiscModule,
    AiAssistantModule,
    LogsModule,
    AnalyticsModule,
    RbacModule,
    PointsModule,
    TaskModule,
    SurveyModule,
    MobileModule,
    ImModule,
    WorkflowModule,
    PartyModule,
    AssessmentModule,
    PetModule,
    DealerModule
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor }
  ]
})
export class AppModule {}
