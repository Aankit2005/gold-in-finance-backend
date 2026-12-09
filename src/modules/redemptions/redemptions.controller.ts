import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { CreateRedemptionDto } from './dto/redemption.dto';
import { RedemptionsService } from './redemptions.service';

@ApiTags('physical-gold')
@ApiBearerAuth()
@Controller('redemptions')
export class RedemptionsController {
  constructor(private readonly redemptions: RedemptionsService) {}

  /** Is the feature on, and what is the minimum? (Declared before ':id' routes.) */
  @Get('config')
  config() {
    return this.redemptions.config();
  }

  @ApiHeader({ name: 'Idempotency-Key', description: 'Unique per attempt; retries return the same request.' })
  @HttpCode(200)
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateRedemptionDto, @Headers('idempotency-key') key?: string) {
    if (!key || key.length < 8 || key.length > 100) {
      throw new BadRequestException('Idempotency-Key header (8-100 characters) is required.');
    }
    return this.redemptions.request(user.sub, dto, key);
  }

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: PaginationDto) {
    return this.redemptions.listMine(user.sub, q.page, q.limit);
  }

  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.redemptions.cancel(user.sub, id);
  }
}
