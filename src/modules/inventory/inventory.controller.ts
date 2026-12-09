import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../../common/decorators/auth.decorators';
import { DepositInventoryDto, ListInventoryMovementsDto } from './dto/inventory.dto';
import { InventoryService } from './inventory.service';

@ApiTags('admin-inventory')
@ApiBearerAuth()
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin/inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('exposure')
  exposure() {
    return this.inventory.getExposure();
  }

  @Get('movements')
  movements(@Query() q: ListInventoryMovementsDto) {
    return this.inventory.listMovements(q.page, q.limit);
  }

  @Roles('SUPER_ADMIN')
  @HttpCode(200)
  @Post('deposit')
  deposit(@Body() dto: DepositInventoryDto, @CurrentUser() a: AuthUser) {
    return this.inventory.deposit(a.sub, dto);
  }
}
