import { Body, Controller, Get, Param, Post } from '@nestjs/common'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { PetTravelService } from './pet.travel.service'

@Controller('pet')
export class PetTravelController {
  constructor(private readonly service: PetTravelService) {}

  @Get('travels')
  list(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.list(auth)
  }

  @Post('travels')
  create(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.create(auth, body)
  }

  @Post('travels/:id/claim')
  claim(@CurrentUser() auth: Record<string, unknown>, @Param('id') id: string) {
    return this.service.claim(auth, id)
  }
}
