import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { PetGomokuService } from './pet.gomoku.service'

@Controller('pet')
export class PetGomokuController {
  constructor(private readonly service: PetGomokuService) {}

  @Get('gomoku/meta')
  meta(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.meta(auth)
  }

  @Get('gomoku/mine')
  mine(@CurrentUser() auth: Record<string, unknown>, @Query() query: Record<string, unknown>) {
    return this.service.mine(auth, query)
  }

  @Post('gomoku/match')
  match(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.match(auth, body)
  }

  @Post('gomoku/:id/join')
  join(@CurrentUser() auth: Record<string, unknown>, @Param('id') id: string) {
    return this.service.join(auth, id)
  }

  @Get('gomoku/:id')
  get(@CurrentUser() auth: Record<string, unknown>, @Param('id') id: string) {
    return this.service.get(auth, id)
  }

  @Post('gomoku/:id/move')
  move(
    @CurrentUser() auth: Record<string, unknown>,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>
  ) {
    return this.service.move(auth, id, body)
  }

  @Post('gomoku/:id/leave')
  leave(@CurrentUser() auth: Record<string, unknown>, @Param('id') id: string) {
    return this.service.leave(auth, id)
  }
}
