/**
 * 公告公开读取（小程序 / 小游戏 / PC 客户端共用）：
 * - GET /notice/list?channel=mp|mg|pc|all：按渠道过滤已发布公告，
 *   仅返回 channels 命中（or 含 all）的公告；非渠道码参数兜底 all。
 * - 指定用户通知：请求携带有效 accessToken 时按其 uid 过滤，仅目标用户可见；
 *   未登录不返回指定用户通知。
 *
 * 免鉴权（@Public）：公告为运营公开内容，各端匿名可读；
 * 写入与审核仍走 /noticeApi（管理端鉴权）。
 */
import { Controller, Get, Query, Req } from '@nestjs/common'
import { Public } from '../../common/decorators/public.decorator'
import { NoticeManageService } from './notice-manage.service'
import {
  getAccessTokenFromRequest,
  verifyAccessToken
} from '../../../lib/access-token-service'

type PublicAuthReq = {
  headers?: Record<string, unknown>
  cookies?: Record<string, string>
  auth?: { uid?: string }
}

@Public()
@Controller('notice')
export class NoticePublicController {
  constructor(private readonly noticeManageService: NoticeManageService) {}

  private resolveUserId(req?: PublicAuthReq): string | null {
    if (!req) return null
    if (req.auth?.uid) return String(req.auth.uid)
    const token = getAccessTokenFromRequest(req as never)
    if (token) {
      const info = verifyAccessToken(token)
      if (info && typeof info === 'object' && 'uid' in info && info.uid) {
        return String(info.uid)
      }
    }
    return null
  }

  @Get('list')
  list(@Req() req: PublicAuthReq, @Query('channel') channel?: string) {
    return this.noticeManageService.publicList(channel, this.resolveUserId(req))
  }
}