import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { LedgerLine, assertBalanced } from './ledger-validation';
import { SYSTEM_ACCOUNTS, SystemAccountCode } from './system-accounts';

export interface PostJournalInput {
  type: 'BUY' | 'SELL' | 'PAYOUT' | 'REDEMPTION' | 'REVERSAL' | 'ADJUSTMENT';
  referenceType: string;
  referenceId: string;
  /** Unique. Posting the same key twice is rejected, which prevents double-posting. */
  idempotencyKey: string;
  description: string;
  lines: LedgerLine[];
  reversesJournalId?: string;
}

/**
 * The ONLY code allowed to write ledger rows.
 * Posted rows are immutable; corrections are new REVERSAL / ADJUSTMENT journals.
 */
@Injectable()
export class LedgerService implements OnModuleInit {
  private readonly systemIds = new Map<string, string>();

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    for (const def of SYSTEM_ACCOUNTS) {
      const account = await this.prisma.ledgerAccount.upsert({
        where: { code: def.code },
        update: {},
        create: { code: def.code, name: def.name, type: def.type, currency: def.currency },
      });
      this.systemIds.set(def.code, account.id);
    }
  }

  systemAccountId(code: SystemAccountCode): string {
    const id = this.systemIds.get(code);
    if (!id) throw new Error(`System ledger account ${code} is not initialised.`);
    return id;
  }

  /** One gold-liability account per customer. Created together with the wallet. */
  async ensureCustomerGoldAccount(tx: Tx, userId: string): Promise<string> {
    const account = await tx.ledgerAccount.upsert({
      where: { code: `CUSTOMER_GOLD:${userId}` },
      update: {},
      create: {
        code: `CUSTOMER_GOLD:${userId}`,
        name: `Customer gold balance ${userId}`,
        type: 'LIABILITY',
        currency: 'GOLD',
        userId,
      },
    });
    return account.id;
  }

  async postJournal(tx: Tx, input: PostJournalInput): Promise<string> {
    assertBalanced(input.lines);
    const journal = await tx.ledgerJournal.create({
      data: {
        type: input.type,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        description: input.description,
        reversesJournalId: input.reversesJournalId ?? null,
        entries: {
          create: input.lines.map((l) => ({
            accountId: l.accountId,
            currency: l.currency,
            direction: l.direction,
            amount: l.amount,
          })),
        },
      },
    });
    return journal.id;
  }

  /** Customer paid `total`: fee is revenue, the rest is owed to the supplier for the gold. */
  async postBuy(
    tx: Tx,
    p: { orderId: string; userId: string; totalPaisa: bigint; feePaisa: bigint; goldValuePaisa: bigint; goldUnits: bigint },
  ): Promise<string> {
    const customer = await this.ensureCustomerGoldAccount(tx, p.userId);
    const lines: LedgerLine[] = [
      { accountId: this.systemAccountId('PAYMENT_CLEARING'), currency: 'NPR', direction: 'DEBIT', amount: p.totalPaisa },
      { accountId: this.systemAccountId('SUPPLIER_SETTLEMENT'), currency: 'NPR', direction: 'CREDIT', amount: p.goldValuePaisa },
      { accountId: this.systemAccountId('PLATFORM_GOLD_RESERVE'), currency: 'GOLD', direction: 'DEBIT', amount: p.goldUnits },
      { accountId: customer, currency: 'GOLD', direction: 'CREDIT', amount: p.goldUnits },
    ];
    if (p.feePaisa > 0n) {
      lines.push({ accountId: this.systemAccountId('PLATFORM_FEE_REVENUE'), currency: 'NPR', direction: 'CREDIT', amount: p.feePaisa });
    }
    return this.postJournal(tx, {
      type: 'BUY',
      referenceType: 'BUY_ORDER',
      referenceId: p.orderId,
      idempotencyKey: `buy:${p.orderId}`,
      description: 'Gold purchase',
      lines,
    });
  }

  /** Customer sold gold: payout becomes owed to the customer, fee is revenue. */
  async postSell(
    tx: Tx,
    p: { orderId: string; userId: string; grossPaisa: bigint; feePaisa: bigint; payoutPaisa: bigint; goldUnits: bigint },
  ): Promise<string> {
    const customer = await this.ensureCustomerGoldAccount(tx, p.userId);
    const lines: LedgerLine[] = [
      { accountId: customer, currency: 'GOLD', direction: 'DEBIT', amount: p.goldUnits },
      { accountId: this.systemAccountId('PLATFORM_GOLD_RESERVE'), currency: 'GOLD', direction: 'CREDIT', amount: p.goldUnits },
      { accountId: this.systemAccountId('SUPPLIER_SETTLEMENT'), currency: 'NPR', direction: 'DEBIT', amount: p.grossPaisa },
      { accountId: this.systemAccountId('CUSTOMER_PAYOUT_PAYABLE'), currency: 'NPR', direction: 'CREDIT', amount: p.payoutPaisa },
    ];
    if (p.feePaisa > 0n) {
      lines.push({ accountId: this.systemAccountId('PLATFORM_FEE_REVENUE'), currency: 'NPR', direction: 'CREDIT', amount: p.feePaisa });
    }
    return this.postJournal(tx, {
      type: 'SELL',
      referenceType: 'SELL_ORDER',
      referenceId: p.orderId,
      idempotencyKey: `sell:${p.orderId}`,
      description: 'Gold sale',
      lines,
    });
  }

  /** Admin paid the customer's sale proceeds to their bank. */
  async postPayout(tx: Tx, p: { withdrawalId: string; amountPaisa: bigint }): Promise<string> {
    return this.postJournal(tx, {
      type: 'PAYOUT',
      referenceType: 'WITHDRAWAL',
      referenceId: p.withdrawalId,
      idempotencyKey: `payout:${p.withdrawalId}`,
      description: 'Sale proceeds paid to customer',
      lines: [
        { accountId: this.systemAccountId('CUSTOMER_PAYOUT_PAYABLE'), currency: 'NPR', direction: 'DEBIT', amount: p.amountPaisa },
        { accountId: this.systemAccountId('PAYMENT_CLEARING'), currency: 'NPR', direction: 'CREDIT', amount: p.amountPaisa },
      ],
    });
  }

  /** Physical gold handed to the customer: it leaves the locker and no longer counts as owed. */
  async postRedemption(tx: Tx, p: { requestId: string; userId: string; goldUnits: bigint }): Promise<string> {
    const customer = await this.ensureCustomerGoldAccount(tx, p.userId);
    return this.postJournal(tx, {
      type: 'REDEMPTION',
      referenceType: 'PHYSICAL_GOLD_REQUEST',
      referenceId: p.requestId,
      idempotencyKey: `redeem:${p.requestId}`,
      description: 'Physical gold handed to customer',
      lines: [
        { accountId: customer, currency: 'GOLD', direction: 'DEBIT', amount: p.goldUnits },
        { accountId: this.systemAccountId('PLATFORM_GOLD_RESERVE'), currency: 'GOLD', direction: 'CREDIT', amount: p.goldUnits },
      ],
    });
  }

  /** Sum of debits and credits for a set of accounts (computed from the ledger, never cached). */
  async totals(where: { code?: string; type?: 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE'; currency?: 'NPR' | 'GOLD' }): Promise<{ debit: bigint; credit: bigint }> {
    const rows = await this.prisma.ledgerEntry.groupBy({
      by: ['direction'],
      where: { account: where },
      _sum: { amount: true },
    });
    let debit = 0n;
    let credit = 0n;
    for (const r of rows) {
      if (r.direction === 'DEBIT') debit = r._sum.amount ?? 0n;
      else credit = r._sum.amount ?? 0n;
    }
    return { debit, credit };
  }

  /** Reconciliation: customer gold according to the ledger vs the wallet projection. */
  async reconcileGold(): Promise<{ ledgerLiabilityUnits: bigint; walletTotalUnits: bigint; reserveUnits: bigint; matches: boolean }> {
    const liability = await this.totals({ type: 'LIABILITY', currency: 'GOLD' });
    const reserve = await this.totals({ code: 'PLATFORM_GOLD_RESERVE' });
    const wallets = await this.prisma.goldWallet.aggregate({ _sum: { availableUnits: true, reservedUnits: true } });
    const ledgerLiabilityUnits = liability.credit - liability.debit;
    const walletTotalUnits = (wallets._sum.availableUnits ?? 0n) + (wallets._sum.reservedUnits ?? 0n);
    const reserveUnits = reserve.debit - reserve.credit;
    return {
      ledgerLiabilityUnits,
      walletTotalUnits,
      reserveUnits,
      matches: ledgerLiabilityUnits === walletTotalUnits && reserveUnits === ledgerLiabilityUnits,
    };
  }
}
