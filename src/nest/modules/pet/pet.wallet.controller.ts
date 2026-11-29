import { Body, Controller, Get, Post, Query } from '@nestjs/common'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { PetWalletService } from './pet.wallet.service'

@Controller('pet')
export class PetWalletController {
  constructor(private readonly service: PetWalletService) {}

  @Get('wallet')
  wallet(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.wallet(auth)
  }

  @Post('wallet/collect')
  collect(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.collect(auth)
  }

  @Post('wallet/shield')
  shield(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.shield(auth)
  }

  @Get('coins/ledger')
  ledger(@CurrentUser() auth: Record<string, unknown>, @Query() query: Record<string, unknown>) {
    return this.service.ledger(auth, query)
  }

  @Post('coins/exchange')
  exchange(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.exchange(auth, body)
  }

  @Get('lottery/prizes')
  prizes(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.prizes(auth)
  }

  @Post('lottery/draw')
  draw(@CurrentUser() auth: Record<string, unknown>, @Body() body: Record<string, unknown>) {
    return this.service.draw(auth, body)
  }

  @Post('airdrop/open')
  airdrop(@CurrentUser() auth: Record<string, unknown>) {
    return this.service.airdrop(auth)
  }
}
