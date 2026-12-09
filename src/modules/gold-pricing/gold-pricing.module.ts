import { Module } from '@nestjs/common';
import { GoldPricingController } from './gold-pricing.controller';
import { GoldPricingService } from './gold-pricing.service';

@Module({
  controllers: [GoldPricingController],
  providers: [GoldPricingService],
  exports: [GoldPricingService],
})
export class GoldPricingModule {}
