import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { nprStr } from '../../common/utils/format';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { LedgerService } from '../ledger/ledger.service';

@Injectable()
export class WithdrawalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async list(status: 'PENDING' | 'PAID' | undefined, page: number, limit: number) {
    const where = status ? { status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.withdrawal.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { bankAccount: true, user: { select: { email: true, phone: true, fullName: true } } },
      }),
      this.prisma.withdrawal.count({ where }),
    ]);
    return {
      page,
      limit,
      total,
      items: rows.map((w) => ({
        id: w.id,
        status: w.status,
        amountNpr: nprStr(w.amountPaisa),
        customer: w.user,
        bank: { bankName: w.bankAccount.bankName, accountName: w.bankAccount.accountName, accountNumber: w.bankAccount.accountNumber },
        reference: w.reference,
        createdAt: w.createdAt,
        paidAt: w.paidAt,
      })),
    };
  }

  /** Admin records that the bank transfer was made. Posts the payout to the ledger. */
  async markPaid(id: string, adminId: string, reference: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id = ${id} FOR UPDATE`;
      const w = await tx.withdrawal.findUnique({ where: { id } });
      if (!w) throw new NotFoundException('Withdrawal not found.');
      if (w.status !== 'PENDING') throw new BadRequestException('Withdrawal is already paid.');
      const journalId = await this.ledger.postPayout(tx, { withdrawalId: w.id, amountPaisa: w.amountPaisa });
      await tx.withdrawal.update({
        where: { id },
        data: { status: 'PAID', reference, paidAt: new Date(), paidById: adminId, journalId },
      });
      await this.audit.log({
        actorId: adminId,
        action: 'WITHDRAWAL_PAID',
        entityType: 'Withdrawal',
        entityId: id,
        metadata: { reference, amountNpr: nprStr(w.amountPaisa) },
      });
      return { id, status: 'PAID', reference };
    });
  }
}
