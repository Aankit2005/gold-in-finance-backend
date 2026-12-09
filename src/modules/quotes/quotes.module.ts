import { Module } from '@nestjs/common';
import { GoldPricingModule } from '../gold-pricing/gold-pricing.module';
import { QuotesController } from './quotes.controller';
import { QuotesService } from './quotes.service';

@Module({
  imports: [GoldPricingModule],
  controllers: [QuotesController],
  providers: [QuotesService],
})
export class QuotesModule {}
