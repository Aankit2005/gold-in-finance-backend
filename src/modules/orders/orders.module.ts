import { Module } from '@nestjs/common';
import { GoldPricingModule } from '../gold-pricing/gold-pricing.module';
import { BuyOrdersService } from './buy-orders.service';
import { OrdersController } from './orders.controller';
import { SellOrdersService } from './sell-orders.service';

@Module({
  imports: [GoldPricingModule],
  controllers: [OrdersController],
  providers: [BuyOrdersService, SellOrdersService],
})
export class OrdersModule {}
