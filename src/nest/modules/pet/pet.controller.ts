import { Body, Controller, Get, Patch, Post, Query } from '@nestjs/common'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { PetCoreService } from './pet.core.service'
import { PetService } from './pet.service'
import { clampInt } from './pet.util'

@Controller('pet')
export class PetController {
  constructor(
    private readonly service: PetService,
    private readonly core: PetCoreService
  ) {}

  @Post('adopt')
  adopt(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.adopt(auth, body)
  }

  @Get('me')
  me(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.me(auth)
  }

  @Patch('me')
  rename(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.rename(auth, body)
  }

  @Post('me/stroke')
  stroke(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.stroke(auth)
  }

  @Post('me/feed')
  feed(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.feed(auth, body)
  }

  @Get('items')
  items(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.items(auth)
  }

  @Get('buff')
  buff(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.buff(auth)
  }

  @Get('events')
  async events(@CurrentUser() auth: Record<string, unknown>, @Query() query: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const page = clampInt(query.page, 1, 100000, 1)
    const pageSize = clampInt(query.pageSize, 1, 50, 20)
    const type = typeof query.type === 'string' ? query.type : ''
    return this.core.listEvents(userId, type, page, pageSize, (page - 1) * pageSize)
  }
}
