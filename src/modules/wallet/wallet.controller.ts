import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { WalletService } from './wallet.service';

@ApiTags('wallet')
@ApiBearerAuth()
@Controller()
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get('wallet')
  summary(@CurrentUser() user: AuthUser) {
    return this.wallet.summary(user.sub);
  }

  @Get('transactions')
  transactions(@CurrentUser() user: AuthUser, @Query() q: PaginationDto) {
    return this.wallet.transactions(user.sub, q.page, q.limit);
  }
}
