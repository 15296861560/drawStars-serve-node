import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { PetVisitService } from './pet.visit.service'

@Controller('pet')
export class PetVisitController {
  constructor(private readonly service: PetVisitService) {}

  @Get('visitors')
  list(@CurrentUser() auth: Record<string, unknown>, @Query() query: Record<string, unknown>) {
    return this.service.list(auth, query)
  }

  @Post('visitors/clean')
  clean(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.clean(auth, body)
  }

  @Patch('visitors/privacy')
  privacy(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.privacy(auth, body)
  }

  @Post('visitors/:userId/visit')
  visit(@CurrentUser() auth: Record<string, unknown>, @Param('userId') userId: string) {
    return this.service.visit(auth, userId)
  }

  @Post('visitors/:userId/prank')
  prank(@CurrentUser() auth: Record<string, unknown>, @Param('userId') userId: string) {
    return this.service.prank(auth, userId)
  }
}
