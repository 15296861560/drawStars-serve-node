/**
 * 发牌助手 PC 管理端控制器（PRD 4.12 / 7.1.4）
 * - 前缀 /api/dealer/admin，鉴权 x-admin-key
 * - @RawResponse：成功回 { code: 0, msg: 'ok', data }；错误由 AllExceptionsFilter 透传
 */
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common'
import { Public } from '../../common/decorators/public.decorator'
import { RawResponse } from '../../common/decorators/raw-response.decorator'
import { DealerAdminService } from './dealer.admin.service'
import { DealerCatalogService } from './dealer.catalog.service'

@Public()
@RawResponse()
@Controller('dealer/admin')
export class DealerAdminController {
  constructor(
    private readonly admin: DealerAdminService,
    private readonly catalog: DealerCatalogService
  ) {}

  private assertKey(key: string) {
    if (!this.admin.checkAdminKey(key)) throw new ForbiddenException('invalid x-admin-key')
  }

  /* ---------- 内置版型（dealer:board:manage） ---------- */

  @Get('boards')
  async boards(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminListBoards(query || {}) }
  }

  @Post('boards')
  async createBoard(@Headers('x-admin-key') key: string, @Body() body: Record<string, unknown>) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminCreateBoard(body || {}) }
  }

  @Put('boards/:id')
  async updateBoard(
    @Headers('x-admin-key') key: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminUpdateBoard(id, body || {}) }
  }

  @Delete('boards/:id')
  async deleteBoard(@Headers('x-admin-key') key: string, @Param('id') id: string) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminDeleteBoard(id) }
  }

  @Patch('boards/:id/status')
  async setBoardStatus(
    @Headers('x-admin-key') key: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminSetBoardStatus(id, body || {}) }
  }

  /* ---------- 内置身份库（dealer:role:manage） ---------- */

  @Get('roles')
  async roles(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminListRoles(query || {}) }
  }

  @Post('roles')
  async createRole(@Headers('x-admin-key') key: string, @Body() body: Record<string, unknown>) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminCreateRole(body || {}) }
  }

  @Put('roles/:id')
  async updateRole(
    @Headers('x-admin-key') key: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminUpdateRole(id, body || {}) }
  }

  @Delete('roles/:id')
  async deleteRole(@Headers('x-admin-key') key: string, @Param('id') id: string) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminDeleteRole(id) }
  }

  /* ---------- 规则文档（dealer:rule:manage） ---------- */

  @Get('rules')
  async rules(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminListRules(query || {}) }
  }

  @Post('rules')
  async createRule(@Headers('x-admin-key') key: string, @Body() body: Record<string, unknown>) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminCreateRule(body || {}) }
  }

  @Put('rules/:id')
  async updateRule(
    @Headers('x-admin-key') key: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminUpdateRule(id, body || {}) }
  }

  @Delete('rules/:id')
  async deleteRule(@Headers('x-admin-key') key: string, @Param('id') id: string) {
    this.assertKey(key)
    return { code: 0, msg: 'ok', data: await this.catalog.adminDeleteRule(id) }
  }

  /* ---------- 参数与开关（dealer:config:manage） ---------- */

  @Get('config')
  async config(@Headers('x-admin-key') key: string) {
    this.assertKey(key)
    return this.admin.getConfig()
  }

  @Patch('config')
  async updateConfig(@Headers('x-admin-key') key: string, @Body() body: Record<string, unknown>) {
    this.assertKey(key)
    return this.admin.updateConfig(body || {})
  }

  /* ---------- 全量记录与统计（dealer:record:view / dealer:stats:view） ---------- */

  @Get('records/rooms')
  async recordsRooms(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return this.admin.rooms(query || {})
  }

  @Get('records/rounds')
  async recordsRounds(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return this.admin.rounds(query || {})
  }

  @Get('records/bets')
  async recordsBets(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return this.admin.bets(query || {})
  }

  @Get('records/ledgers')
  async recordsLedgers(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return this.admin.ledgers(query || {})
  }

  @Get('stats')
  async stats(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return this.admin.stats(query || {})
  }
}
