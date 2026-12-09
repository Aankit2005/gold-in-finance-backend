import { ForbiddenException, Injectable } from '@nestjs/common';
import { DomainError } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';

@Injectable()
export class TradeEligibilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** Account must be active, and KYC approved when KYC is required. */
  async assertCanTrade(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.status !== 'ACTIVE') throw new ForbiddenException('Your account is not active.');
    if ((await this.settings.getBool('kyc.required')) && user.kycStatus !== 'APPROVED') {
      throw new DomainError('KYC_REQUIRED', 'Complete identity verification (KYC) before trading.');
    }
  }
}
