/**
 * 发牌助手小程序端控制器（PRD 7.1.1–7.1.3）
 * - 前缀 /api/dealer（main.ts 剥 /api 后进入 @Controller('dealer')）
 * - @Public：与 party 域一致，通过 resolveClientKey 解析身份（tk_ 登录 / dk_ 设备键 / ip_）
 * - 成功回包走 ResponseInterceptor 包装为 { status: true, msg: 'ok', data }
 * - 业务错误抛 DealerException → AllExceptionsFilter 输出 { status:false, code, msg, data:null }
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common'
import { Public } from '../../common/decorators/public.decorator'
import { DealerCatalogService } from './dealer.catalog.service'
import { DealerException } from './dealer.exception'
import { DealerRoomService } from './dealer.room.service'
import { DEALER_CODES } from './dealer.data'
import { PartyRequestLike, resolveClientKey } from '../party/party.util'

function clientKeyOf(request: PartyRequestLike): string {
  return resolveClientKey(request)
}

@Public()
@Controller('dealer')
export class DealerController {
  private hits = new Map<string, number[]>()

  constructor(
    private readonly catalog: DealerCatalogService,
    private readonly rooms: DealerRoomService
  ) {}

  /** 轻量内存限流：同一身份 1 分钟内超过 limit 次则拒绝（房号预检 / 加入防枚举） */
  private assertRate(scope: string, key: string, limit: number) {
    const now = Date.now()
    const bucketKey = scope + ':' + key
    const arr = (this.hits.get(bucketKey) || []).filter(t => now - t < 60000)
    if (arr.length >= limit) {
      throw new DealerException(DEALER_CODES.RATE_LIMIT, '操作过于频繁，请稍后再试', 429)
    }
    arr.push(now)
    this.hits.set(bucketKey, arr)
    if (this.hits.size > 8000) this.hits.clear()
  }

  /* ---------- 目录与规则 ---------- */

  @Get('catalog')
  async catalogView(@Query('game') game?: string) {
    return this.catalog.getCatalog(game || 'werewolf')
  }

  @Get('rules')
  async rules(@Query() query: Record<string, unknown>) {
    return this.catalog.listRules(query)
  }

  @Get('rules/:id')
  async ruleDetail(@Param('id') id: string) {
    return this.catalog.getRuleDetail(id)
  }

  /* ---------- 房间 ---------- */

  @Post('rooms')
  async createRoom(@Body() body: Record<string, unknown>, @Req() request: PartyRequestLike) {
    return this.rooms.createRoom(clientKeyOf(request), body || {})
  }

  @Get('rooms/active')
  async activeRoom(@Req() request: PartyRequestLike) {
    return this.rooms.getActiveRoom(clientKeyOf(request))
  }

  /** 查找附近可加入的牌局：latitude / longitude / radius（默认 50 米） */
  @Get('rooms/nearby')
  async nearby(@Query() query: Record<string, unknown>, @Req() request: PartyRequestLike) {
    const key = clientKeyOf(request)
    this.assertRate('nearby', key, 20)
    return this.rooms.nearby(query || {}, key)
  }

  @Get('rooms/by-no/:roomNo')
  async roomByNo(@Param('roomNo') roomNo: string, @Req() request: PartyRequestLike) {
    const key = clientKeyOf(request)
    this.assertRate('lookup', key, 20)
    return this.rooms.roomByNo(roomNo, key)
  }

  @Post('rooms/:id/join')
  async joinRoom(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Req() request: PartyRequestLike
  ) {
    const key = clientKeyOf(request)
    this.assertRate('join', key, 10)
    return this.rooms.joinRoom(id, key, body || {})
  }

  @Get('rooms/:id')
  async roomDetail(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.roomDetail(id, clientKeyOf(request))
  }

  @Post('rooms/:id/seat')
  async claimSeat(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Req() request: PartyRequestLike
  ) {
    return this.rooms.claimSeat(id, clientKeyOf(request), body && body.seatNo)
  }

  @Delete('rooms/:id/seat')
  async leaveSeat(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.leaveSeat(id, clientKeyOf(request))
  }

  @Post('rooms/:id/leave')
  async leaveRoom(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.leaveRoom(id, clientKeyOf(request))
  }

  @Patch('rooms/:id/board')
  async updateBoard(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Req() request: PartyRequestLike
  ) {
    return this.rooms.updateBoard(id, clientKeyOf(request), body || {})
  }

  @Post('rooms/:id/deal')
  async deal(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.deal(id, clientKeyOf(request))
  }

  @Get('rooms/:id/identity')
  async identity(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.getIdentity(id, clientKeyOf(request))
  }

  @Get('rooms/:id/assignments')
  async assignments(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.getAssignments(id, clientKeyOf(request))
  }

  @Put('rooms/:id/bets/me')
  async placeBet(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Req() request: PartyRequestLike
  ) {
    return this.rooms.placeBet(id, clientKeyOf(request), body && body.tier)
  }

  @Delete('rooms/:id/bets/me')
  async withdrawBet(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.withdrawBet(id, clientKeyOf(request))
  }

  @Post('rooms/:id/void')
  async voidRound(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.voidRound(id, clientKeyOf(request))
  }

  @Post('rooms/:id/finish')
  async finish(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Req() request: PartyRequestLike
  ) {
    return this.rooms.finishRound(id, clientKeyOf(request), body && body.winningCamp)
  }

  @Post('rooms/:id/next-round')
  async nextRound(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.nextRound(id, clientKeyOf(request))
  }

  @Post('rooms/:id/dissolve')
  async dissolve(@Param('id') id: string, @Req() request: PartyRequestLike) {
    return this.rooms.dissolveRoom(id, clientKeyOf(request))
  }

  /* ---------- 游戏记录 / 投注记录 ---------- */

  @Get('records')
  async records(@Query() query: Record<string, unknown>, @Req() request: PartyRequestLike) {
    return this.rooms.listRecords(clientKeyOf(request), query || {})
  }

  @Get('records/:roundId')
  async recordDetail(@Param('roundId') roundId: string, @Req() request: PartyRequestLike) {
    return this.rooms.recordDetail(roundId, clientKeyOf(request))
  }

  @Get('bets/summary')
  async betsSummary(@Req() request: PartyRequestLike) {
    return this.rooms.betsSummary(clientKeyOf(request))
  }

  @Get('bets')
  async bets(@Query() query: Record<string, unknown>, @Req() request: PartyRequestLike) {
    return this.rooms.listBets(clientKeyOf(request), query || {})
  }
}
