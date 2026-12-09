import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { gramsStr, nprStr } from '../../common/utils/format';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { LedgerService } from '../ledger/ledger.service';
import { SettingsService } from '../settings/settings.service';
import { SETTING_DEFS } from '../settings/settings.definitions';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  async dashboard() {
    const [customers, kycPending, buys, sells, pendingWithdrawals, rec, fees, payable, redemptionsPending, redemptionsApproved] = await Promise.all([
      this.prisma.user.count({ where: { role: 'CUSTOMER' } }),
      this.prisma.user.count({ where: { kycStatus: 'PENDING' } }),
      this.prisma.goldTransaction.aggregate({ where: { type: 'BUY' }, _sum: { nprPaisa: true, goldUnits: true }, _count: true }),
      this.prisma.goldTransaction.aggregate({ where: { type: 'SELL' }, _sum: { nprPaisa: true, goldUnits: true }, _count: true }),
      this.prisma.withdrawal.aggregate({ where: { status: 'PENDING' }, _sum: { amountPaisa: true }, _count: true }),
      this.ledger.reconcileGold(),
      this.ledger.totals({ code: 'PLATFORM_FEE_REVENUE' }),
      this.ledger.totals({ code: 'CUSTOMER_PAYOUT_PAYABLE' }),
      this.prisma.physicalGoldRequest.count({ where: { status: 'PENDING' } }),
      this.prisma.physicalGoldRequest.count({ where: { status: 'APPROVED' } }),
    ]);
    return {
      customers,
      kycPending,
      buy: { count: buys._count, volumeNpr: nprStr(buys._sum.nprPaisa ?? 0n), goldGrams: gramsStr(buys._sum.goldUnits ?? 0n) },
      sell: { count: sells._count, volumeNpr: nprStr(sells._sum.nprPaisa ?? 0n), goldGrams: gramsStr(sells._sum.goldUnits ?? 0n) },
      feeRevenueNpr: nprStr(fees.credit - fees.debit),
      pendingWithdrawals: { count: pendingWithdrawals._count, amountNpr: nprStr(pendingWithdrawals._sum.amountPaisa ?? 0n) },
      payoutPayableNpr: nprStr(payable.credit - payable.debit),
      physicalGoldRequests: { pending: redemptionsPending, approved: redemptionsApproved },
      customerGoldLiabilityGrams: gramsStr(rec.ledgerLiabilityUnits),
      ledgerReserveGrams: gramsStr(rec.reserveUnits),
      reconciliation: rec.matches ? 'MATCH' : 'MISMATCH',
      note: 'Ledger reserve is a bookkeeping figure. It must still be verified against physically audited gold held by the custodian.',
    };
  }

  async reconciliation() {
    const r = await this.ledger.reconcileGold();
    return {
      status: r.matches ? 'MATCH' : 'MISMATCH',
      ledgerCustomerGoldGrams: gramsStr(r.ledgerLiabilityUnits),
      walletProjectionGrams: gramsStr(r.walletTotalUnits),
      ledgerReserveGrams: gramsStr(r.reserveUnits),
    };
  }

  async customers(search: string | undefined, kycStatus: 'NOT_SUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED' | undefined, page: number, limit: number) {
    const base = { role: 'CUSTOMER' as const, ...(kycStatus ? { kycStatus } : {}) };
    const where = search
      ? { ...base, OR: [{ email: { contains: search, mode: 'insensitive' as const } }, { phone: { contains: search } }, { fullName: { contains: search, mode: 'insensitive' as const } }] }
      : base;
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit, include: { wallet: true } }),
      this.prisma.user.count({ where }),
    ]);
    return {
      page,
      limit,
      total,
      items: rows.map((u) => ({
        id: u.id,
        email: u.email,
        phone: u.phone,
        fullName: u.fullName,
        status: u.status,
        kycStatus: u.kycStatus,
        goldGrams: gramsStr(u.wallet?.availableUnits ?? 0n),
        createdAt: u.createdAt,
      })),
    };
  }

  async customer(id: string) {
    const u = await this.prisma.user.findUnique({ where: { id }, include: { wallet: true, kyc: true } });
    if (!u) throw new NotFoundException('Customer not found.');
    let reviewerName: string | null = null;
    if (u.kyc?.reviewedById) {
      const reviewer = await this.prisma.user.findUnique({
        where: { id: u.kyc.reviewedById },
        select: { fullName: true },
      });
      reviewerName = reviewer?.fullName ?? null;
    }
    return {
      id: u.id,
      email: u.email,
      phone: u.phone,
      fullName: u.fullName,
      status: u.status,
      kycStatus: u.kycStatus,
      kyc: u.kyc && {
        idType: u.kyc.idType,
        idNumber: u.kyc.idNumber,
        dateOfBirth: u.kyc.dateOfBirth,
        status: u.kyc.status,
        submittedAt: u.kyc.submittedAt,
        reviewedAt: u.kyc.reviewedAt,
        reviewedById: u.kyc.reviewedById,
        reviewedBy: reviewerName,
        rejectionReason: u.kyc.rejectionReason,
      },
      goldGrams: gramsStr(u.wallet?.availableUnits ?? 0n),
      investedNpr: nprStr((u.wallet?.costBasisPaisa ?? 0n) + (u.wallet?.feesBasisPaisa ?? 0n)),
      createdAt: u.createdAt,
    };
  }

  async setUserStatus(id: string, status: 'ACTIVE' | 'SUSPENDED', actorId: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user || user.role !== 'CUSTOMER') throw new NotFoundException('Customer not found.');
    await this.prisma.user.update({ where: { id }, data: { status } });
    if (status === 'SUSPENDED') {
      await this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await this.audit.log({ actorId, action: `USER_${status}`, entityType: 'User', entityId: id });
    return { id, status };
  }

  async transactions(page: number, limit: number) {
    const [rows, total] = await Promise.all([
      this.prisma.goldTransaction.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { user: { select: { email: true } } },
      }),
      this.prisma.goldTransaction.count(),
    ]);
    return {
      page,
      limit,
      total,
      items: rows.map((t) => ({
        id: t.id,
        type: t.type,
        customer: t.user.email,
        goldGrams: gramsStr(t.goldUnits),
        amountNpr: nprStr(t.nprPaisa),
        feeNpr: nprStr(t.feePaisa),
        journalId: t.journalId,
        createdAt: t.createdAt,
      })),
    };
  }

  async settingsList() {
    const values = await this.settings.getAll();
    return Object.entries(SETTING_DEFS).map(([key, def]) => ({ key, value: values[key], default: def.default, description: def.description }));
  }

  async updateSetting(key: string, value: string, actorId: string, reason?: string) {
    const trimmedReason = reason?.trim();
    if (key === 'trading.paused') {
      if (!trimmedReason) {
        throw new BadRequestException('A reason is required when pausing or resuming trading.');
      }
      if (trimmedReason.length > 500) {
        throw new BadRequestException('Reason must not exceed 500 characters.');
      }
    }

    const financialPolicyKeys = new Set([
      'trading.paused',
      'purchase.fixed_amount.enabled',
      'purchase.fixed_quantity.enabled',
      'fee.buy_fixed_amount_percent',
      'fee.buy_fixed_quantity_percent',
      'fee.buy_percent',
      'fee.sell_percent',
      'limits.min_money_npr',
      'limits.max_money_npr',
      'limits.min_gold_grams',
      'limits.max_gold_grams',
      'redemption.min_grams',
    ]);

    // Financial policy settings must be updated atomically with audit logging in a single Prisma transaction
    if (financialPolicyKeys.has(key)) {
      return this.prisma.$transaction(async (tx) => {
        const row = await tx.systemSetting.findUnique({ where: { key } });
        const before = row?.value ?? SETTING_DEFS[key].default;
        const after = await this.settings.set(key, value, actorId, tx);

        await this.audit.log(
          {
            actorId,
            action: 'SETTING_CHANGED',
            entityType: 'SystemSetting',
            entityId: key,
            metadata: {
              before: before ?? null,
              after,
              ...(trimmedReason ? { reason: trimmedReason } : {}),
            },
          },
          tx,
        );

        return { key, value: after };
      });
    }

    const before = (await this.settings.getAll())[key];
    const after = await this.settings.set(key, value, actorId);
    await this.audit.log({
      actorId,
      action: 'SETTING_CHANGED',
      entityType: 'SystemSetting',
      entityId: key,
      metadata: {
        before: before ?? null,
        after,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      },
    });
    return { key, value: after };
  }

  async auditLogs(page: number, limit: number) {
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
      this.prisma.auditLog.count(),
    ]);
    return { page, limit, total, items };
  }
}
