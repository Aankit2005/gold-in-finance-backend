import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../../common/decorators/auth.decorators';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { PublishRateDto } from '../gold-pricing/dto/publish-rate.dto';
import { RejectKycDto } from '../kyc/dto/kyc.dto';
import { AdminNoteDto, ListRedemptionsDto, RejectRedemptionDto } from '../redemptions/dto/redemption.dto';
import { RedemptionsService } from '../redemptions/redemptions.service';
import { KycService } from '../kyc/kyc.service';
import { WithdrawalsService } from '../withdrawals/withdrawals.service';
import { AdminService } from './admin.service';
import { ListCustomersDto, ListWithdrawalsDto, MarkPaidDto, SetSettingDto } from './dto/admin.dto';

/**
 * All routes here require ADMIN or SUPER_ADMIN.
 * TODO (before live): require re-authentication / MFA for the sensitive actions
 * (publish rate, change settings, mark withdrawal paid, suspend user).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly pricing: GoldPricingService,
    private readonly kyc: KycService,
    private readonly withdrawals: WithdrawalsService,
    private readonly redemptions: RedemptionsService,
  ) {}

  @Get('dashboard') dashboard() { return this.admin.dashboard(); }
  @Get('reconciliation') reconciliation() { return this.admin.reconciliation(); }

  @Get('customers') customers(@Query() q: ListCustomersDto) { return this.admin.customers(q.search, q.kycStatus, q.page, q.limit); }
  @Get('customers/:id') customer(@Param('id') id: string) { return this.admin.customer(id); }

  @Roles('SUPER_ADMIN') @HttpCode(200) @Post('customers/:id/suspend')
  suspend(@Param('id') id: string, @CurrentUser() a: AuthUser) { return this.admin.setUserStatus(id, 'SUSPENDED', a.sub); }

  @Roles('SUPER_ADMIN') @HttpCode(200) @Post('customers/:id/activate')
  activate(@Param('id') id: string, @CurrentUser() a: AuthUser) { return this.admin.setUserStatus(id, 'ACTIVE', a.sub); }

  @HttpCode(200) @Post('kyc/:userId/approve')
  approveKyc(@Param('userId') userId: string, @CurrentUser() a: AuthUser) { return this.kyc.review(userId, a.sub, true); }

  @HttpCode(200) @Post('kyc/:userId/reject')
  rejectKyc(@Param('userId') userId: string, @Body() dto: RejectKycDto, @CurrentUser() a: AuthUser) {
    return this.kyc.review(userId, a.sub, false, dto.reason);
  }

  @Get('kyc/:userId/documents') kycDocuments(@Param('userId') userId: string) { return this.kyc.listForAdmin(userId); }

  /** Streams one KYC photo to the reviewer. Never cached; every view is audited. */
  @Get('kyc/documents/:docId/file')
  @Header('Cache-Control', 'no-store')
  async kycDocumentFile(@Param('docId') docId: string, @CurrentUser() a: AuthUser) {
    const f = await this.kyc.fileForAdmin(docId, a.sub);
    return new StreamableFile(f.buffer, { type: f.contentType, disposition: 'inline' });
  }

  /** Publish today's FENEGOSIDA 24K rate (per tola). */
  @HttpCode(200) @Post('gold-rates')
  publishRate(@Body() dto: PublishRateDto, @CurrentUser() a: AuthUser) {
    return this.pricing.publishRate(dto.perTolaNpr, a.sub, dto.confirmLargeChange === true);
  }

  @Get('settings') settings() { return this.admin.settingsList(); }
  @Roles('SUPER_ADMIN') @Put('settings')
  updateSetting(@Body() dto: SetSettingDto, @CurrentUser() a: AuthUser) { return this.admin.updateSetting(dto.key, dto.value, a.sub, dto.reason); }

  @Get('transactions') transactions(@Query() q: PaginationDto) { return this.admin.transactions(q.page, q.limit); }

  @Get('withdrawals') listWithdrawals(@Query() q: ListWithdrawalsDto) { return this.withdrawals.list(q.status, q.page, q.limit); }
  @HttpCode(200) @Post('withdrawals/:id/mark-paid')
  markPaid(@Param('id') id: string, @Body() dto: MarkPaidDto, @CurrentUser() a: AuthUser) {
    return this.withdrawals.markPaid(id, a.sub, dto.reference);
  }

  // ---- physical gold requests ----
  @Get('redemptions') listRedemptions(@Query() q: ListRedemptionsDto) { return this.redemptions.adminList(q.status, q.page, q.limit); }
  @HttpCode(200) @Post('redemptions/:id/approve')
  approveRedemption(@Param('id') id: string, @Body() dto: AdminNoteDto, @CurrentUser() a: AuthUser) { return this.redemptions.approve(id, a.sub, dto.note); }
  @HttpCode(200) @Post('redemptions/:id/complete')
  completeRedemption(@Param('id') id: string, @Body() dto: AdminNoteDto, @CurrentUser() a: AuthUser) { return this.redemptions.complete(id, a.sub, dto.note); }
  @HttpCode(200) @Post('redemptions/:id/reject')
  rejectRedemption(@Param('id') id: string, @Body() dto: RejectRedemptionDto, @CurrentUser() a: AuthUser) { return this.redemptions.reject(id, a.sub, dto.reason); }

  @Get('audit-logs') auditLogs(@Query() q: PaginationDto) { return this.admin.auditLogs(q.page, q.limit); }
}
