import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { PetFriendService } from './pet.friend.service'

@Controller('pet')
export class PetFriendController {
  constructor(private readonly service: PetFriendService) {}

  @Get('friends')
  list(@CurrentUser() auth: Record<string, unknown>, @Query() query: Record<string, unknown>) {
    return this.service.list(auth, query)
  }

  @Get('friends/:userId')
  detail(@CurrentUser() auth: Record<string, unknown>, @Param('userId') userId: string) {
    return this.service.detail(auth, userId)
  }

  @Post('friends/:userId/feed')
  feed(
    @CurrentUser() auth: Record<string, unknown>,
    @Param('userId') userId: string,
    @Body() body: Record<string, unknown>
  ) {
    return this.service.feed(auth, userId, body)
  }

  @Delete('friends/:userId')
  release(@CurrentUser() auth: Record<string, unknown>, @Param('userId') userId: string) {
    return this.service.release(auth, userId)
  }
}
