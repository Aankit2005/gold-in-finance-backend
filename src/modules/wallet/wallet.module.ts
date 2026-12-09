import { Module } from '@nestjs/common';
import { GoldPricingModule } from '../gold-pricing/gold-pricing.module';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  imports: [GoldPricingModule],
  controllers: [WalletController],
  providers: [WalletService],
  exports: [WalletService],
})
export class WalletModule {}
