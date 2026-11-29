import { Controller, Get, Param, Post } from '@nestjs/common'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { PetSkinService } from './pet.skin.service'

@Controller('pet')
export class PetSkinController {
  constructor(private readonly service: PetSkinService) {}

  @Get('skins')
  list(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.list(auth)
  }

  @Post('skins/:key/equip')
  equip(@CurrentUser() auth: Record<string, unknown>, @Param('key') key: string) {
    return this.service.equip(auth, key)
  }
}
