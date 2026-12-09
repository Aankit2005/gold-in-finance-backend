import { Module } from '@nestjs/common';
import { GoldPricingModule } from '../gold-pricing/gold-pricing.module';
import { KycModule } from '../kyc/kyc.module';
import { RedemptionsModule } from '../redemptions/redemptions.module';
import { WithdrawalsModule } from '../withdrawals/withdrawals.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

@Module({
  imports: [GoldPricingModule, KycModule, WithdrawalsModule, RedemptionsModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
