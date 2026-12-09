import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/auth.decorators';
import { GoldPricingService } from './gold-pricing.service';

@ApiTags('gold-pricing')
@Controller('gold')
export class GoldPricingController {
  constructor(private readonly pricing: GoldPricingService) {}

  @Public()
  @Get('rate')
  currentRate() {
    return this.pricing.currentView();
  }

  @Public()
  @Get('purchase-policy')
  purchasePolicy() {
    return this.pricing.getPurchasePolicy();
  }

  @Public()
  @Get('rates/history')
  history(@Query('limit') limit?: string) {
    const n = Math.min(Math.max(parseInt(limit ?? '30', 10) || 30, 1), 365);
    return this.pricing.history(n);
  }
}
