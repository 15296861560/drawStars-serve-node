/**
 * 管理端控制器（x-admin-key；HTTP 恒 200，业务码 0 成功）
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
  Query,
} from '@nestjs/common'
import { Public } from '../../common/decorators/public.decorator'
import { RawResponse } from '../../common/decorators/raw-response.decorator'
import { PetAdminService } from './pet.admin.service'

@Public()
@RawResponse()
@Controller('pet/admin')
export class PetAdminController {
  constructor(private readonly service: PetAdminService) {}

  private assertKey(key: string) {
    if (!this.service.checkAdminKey(key)) throw new ForbiddenException('invalid x-admin-key')
  }

  @Get('config')
  async configs(@Headers('x-admin-key') key: string, @Query('group') group?: string) {
    this.assertKey(key)
    return this.service.getConfigs(group)
  }

  @Patch('config')
  async updateConfig(
    @Headers('x-admin-key') key: string,
    @Query('group') group: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return this.service.updateConfig(String(group || body.group || ''), body)
  }

  @Get('users')
  async users(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return this.service.users(query)
  }

  @Get('users/:userId')
  async userDetail(@Headers('x-admin-key') key: string, @Param('userId') userId: string) {
    this.assertKey(key)
    if (!/^\d+$/.test(userId)) return { code: 400, msg: 'userId 不合法', data: {} }
    return this.service.userDetail(BigInt(userId))
  }

  @Get('stats')
  async stats(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return this.service.stats(query)
  }

  @Get('audit')
  async audit(@Headers('x-admin-key') key: string, @Query() query: Record<string, unknown>) {
    this.assertKey(key)
    return this.service.audit(query)
  }

  @Post('audit')
  async createAudit(@Headers('x-admin-key') key: string, @Body() body: Record<string, unknown>) {
    this.assertKey(key)
    return this.service.createAudit(body)
  }

  @Patch('audit/:id')
  async handleAudit(
    @Headers('x-admin-key') key: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return this.service.handleAudit(id, body)
  }

  @Get('items')
  async items(@Headers('x-admin-key') key: string) {
    this.assertKey(key)
    return this.service.items()
  }

  @Post('items')
  async createItem(
    @Headers('x-admin-key') key: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return this.service.createItem(body)
  }

  @Patch('items/:itemKey')
  async updateItem(
    @Headers('x-admin-key') key: string,
    @Param('itemKey') itemKey: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return this.service.updateItem(itemKey, body)
  }

  @Delete('items/:itemKey')
  async deleteItem(
    @Headers('x-admin-key') key: string,
    @Param('itemKey') itemKey: string
  ) {
    this.assertKey(key)
    return this.service.deleteItem(itemKey)
  }

  @Get('skin')
  async skins(@Headers('x-admin-key') key: string) {
    this.assertKey(key)
    return this.service.skins()
  }

  @Patch('skin/:key')
  async updateSkin(
    @Headers('x-admin-key') key: string,
    @Param('key') skinKey: string,
    @Body() body: Record<string, unknown>
  ) {
    this.assertKey(key)
    return this.service.updateSkin(skinKey, body)
  }
}
