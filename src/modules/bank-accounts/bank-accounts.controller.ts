import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateBankAccountDto } from './dto/bank-account.dto';

const mask = (n: string) => (n.length <= 4 ? n : `${'*'.repeat(n.length - 4)}${n.slice(-4)}`);

@ApiTags('bank-accounts')
@ApiBearerAuth()
@Controller('bank-accounts')
export class BankAccountsController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateBankAccountDto) {
    const a = await this.prisma.bankAccount.create({ data: { userId: user.sub, ...dto } });
    return { id: a.id, bankName: a.bankName, accountName: a.accountName, accountNumber: mask(a.accountNumber) };
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    const rows = await this.prisma.bankAccount.findMany({ where: { userId: user.sub, isActive: true } });
    return rows.map((a) => ({ id: a.id, bankName: a.bankName, accountName: a.accountName, accountNumber: mask(a.accountNumber) }));
  }
}
