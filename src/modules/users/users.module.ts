import { Global, Module } from '@nestjs/common';
import { TradeEligibilityService } from './trade-eligibility.service';
import { UsersController } from './users.controller';

@Global()
@Module({
  controllers: [UsersController],
  providers: [TradeEligibilityService],
  exports: [TradeEligibilityService],
})
export class UsersModule {}
