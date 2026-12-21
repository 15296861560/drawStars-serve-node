/**
 * 意见反馈管理接口（PC 管理端）：
 * - GET  /feedbackApi/list       分页查询反馈（page/pageSize/status/keyword）
 * - PUT  /feedbackApi/status/:id 更新处理状态（open/processing/closed）
 * 提交端为移动端 /api/party/feedback（mobile.controller），落库 mobileFeedback 表。
 */
import { Controller, Get, Param, Put, Query } from '@nestjs/common'
import { FeedbackManageService } from './feedback-manage.service'

@Controller('feedbackApi')
export class FeedbackManageController {
  constructor(private readonly feedbackManageService: FeedbackManageService) {}

  @Get('list')
  list(@Query() query: Record<string, string>) {
    return this.feedbackManageService.list(query)
  }

  @Put('status/:id')
  updateStatus(
    @Param('id') id: string,
    @Query('status') status: string
  ) {
    return this.feedbackManageService.updateStatus(Number(id), status)
  }
}