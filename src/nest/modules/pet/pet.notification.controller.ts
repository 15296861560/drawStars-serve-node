import { Controller, Get, Param, Post } from '@nestjs/common'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { PetNotificationService } from './pet.notification.service'

@Controller('pet')
export class PetNotificationController {
  constructor(private readonly service: PetNotificationService) {}

  @Get('notifications')
  list(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.list(auth)
  }

  @Post('notifications/:id/read')
  read(@CurrentUser() auth: Record<string, unknown>, @Param('id') id: string) {
    return this.service.read(auth, id)
  }
}
