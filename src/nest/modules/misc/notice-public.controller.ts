/**
 * 公告公开读取（小程序 / 小游戏 / PC 客户端共用）：
 * - GET /notice/list?channel=mp|mg|pc|all：按渠道过滤已发布公告，
 *   仅返回 channels 命中（or 含 all）的公告；非渠道码参数兜底 all。
 *
 * 免鉴权（@Public）：公告为运营公开内容，各端匿名可读；
 * 写入与审核仍走 /noticeApi（管理端鉴权）。
 */
import { Controller, Get, Query } from '@nestjs/common'
import { Public } from '../../common/decorators/public.decorator'
import { NoticeManageService } from './notice-manage.service'

@Public()
@Controller('notice')
export class NoticePublicController {
  constructor(private readonly noticeManageService: NoticeManageService) {}

  @Get('list')
  list(@Query('channel') channel?: string) {
    return this.noticeManageService.publicList(channel)
  }
}