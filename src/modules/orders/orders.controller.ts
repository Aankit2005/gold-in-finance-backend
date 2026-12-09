import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { BuyOrdersService } from './buy-orders.service';
import { PlaceBuyOrderDto, PlaceSellOrderDto } from './dto/order.dto';
import { SellOrdersService } from './sell-orders.service';

function requireKey(key?: string): string {
  if (!key || key.length < 8 || key.length > 100) {
    throw new BadRequestException('Idempotency-Key header (8-100 characters) is required.');
  }
  return key;
}

@ApiTags('orders')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly buy: BuyOrdersService,
    private readonly sell: SellOrdersService,
  ) {}

  @ApiHeader({ name: 'Idempotency-Key', description: 'Unique per attempt; retries with the same key return the same order.' })
  @HttpCode(200)
  @Post('buy')
  placeBuy(@CurrentUser() user: AuthUser, @Body() dto: PlaceBuyOrderDto, @Headers('idempotency-key') key?: string) {
    return this.buy.place(user.sub, dto.quoteId, requireKey(key));
  }

  @Get('buy/:id')
  getBuy(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.buy.get(user.sub, id);
  }

  @ApiHeader({ name: 'Idempotency-Key', description: 'Unique per attempt; retries with the same key return the same order.' })
  @HttpCode(200)
  @Post('sell')
  placeSell(@CurrentUser() user: AuthUser, @Body() dto: PlaceSellOrderDto, @Headers('idempotency-key') key?: string) {
    return this.sell.place(user.sub, dto.quoteId, dto.bankAccountId, requireKey(key));
  }
}
