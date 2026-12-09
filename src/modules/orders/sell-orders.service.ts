import { Injectable } from '@nestjs/common';
import type { SellOrder, Withdrawal } from '@prisma/client';
import { DomainError, costBasisOut } from '../../common/money';
import { gramsStr, nprStr, priceStr } from '../../common/utils/format';
import { isUniqueViolation } from '../../common/utils/prisma-errors';
import { PrismaService } from '../../prisma/prisma.service';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { LedgerService } from '../ledger/ledger.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';

type SellWithWithdrawal = SellOrder & { withdrawal: Withdrawal | null };

@Injectable()
export class SellOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly pricing: GoldPricingService,
    private readonly eligibility: TradeEligibilityService,
  ) {}

  /**
   * Sells instantly: gold is debited under a row lock (no double-spend), the sale is posted to the
   * ledger, and a pending withdrawal is created for the bank payout.
   */
  async place(userId: string, quoteId: string, bankAccountId: string, idempotencyKey: string) {
    const existing = await this.find(userId, idempotencyKey);
    if (existing) return this.present(existing);

    await this.eligibility.assertCanTrade(userId);
    await this.pricing.getTradableRate();

    try {
      const order = await this.prisma.$transaction(async (tx) => {
        // Serialise all operations on this customer's gold.
        await tx.$queryRaw`SELECT id FROM gold_wallets WHERE "userId" = ${userId} FOR UPDATE`;

        const bank = await tx.bankAccount.findUnique({ where: { id: bankAccountId } });
        if (!bank || bank.userId !== userId || !bank.isActive) {
          throw new DomainError('INVALID_BANK_ACCOUNT', 'Choose one of your saved bank accounts.');
        }
        const quote = await tx.goldQuote.findUnique({ where: { id: quoteId } });
        if (!quote || quote.userId !== userId || quote.side !== 'SELL') throw new DomainError('QUOTE_NOT_FOUND', 'Quote not found.');
        const now = new Date();
        if (quote.expiresAt <= now) throw new DomainError('QUOTE_EXPIRED', 'This quote has expired. Please get a new one.');
        const claimed = await tx.goldQuote.updateMany({ where: { id: quote.id, usedAt: null }, data: { usedAt: now } });
        if (claimed.count !== 1) throw new DomainError('QUOTE_USED', 'This quote has already been used.');

        const wallet = await tx.goldWallet.findUniqueOrThrow({ where: { userId } });
        if (wallet.availableUnits < quote.goldUnits) {
          throw new DomainError('INSUFFICIENT_GOLD', 'You do not own enough gold for this sale.');
        }
        // Cost basis and fees basis leave proportionally with the gold sold (out of everything owned, incl. reserved).
        const totalOwned = wallet.availableUnits + wallet.reservedUnits;
        const basisOut = costBasisOut(wallet.costBasisPaisa, quote.goldUnits, totalOwned);
        const feeBasisOut = costBasisOut(wallet.feesBasisPaisa, quote.goldUnits, totalOwned);

        const sale = await tx.sellOrder.create({
          data: {
            userId,
            quoteId,
            idempotencyKey,
            goldUnits: quote.goldUnits,
            grossPaisa: quote.grossPaisa,
            feePaisa: quote.feePaisa,
            payoutPaisa: quote.totalPaisa,
            pricePerGramUnits: quote.pricePerGramUnits,
          },
        });
        const journalId = await this.ledger.postSell(tx, {
          orderId: sale.id,
          userId,
          grossPaisa: quote.grossPaisa,
          feePaisa: quote.feePaisa,
          payoutPaisa: quote.totalPaisa,
          goldUnits: quote.goldUnits,
        });
        await tx.goldWallet.update({
          where: { userId },
          data: {
            availableUnits: { decrement: quote.goldUnits },
            costBasisPaisa: { decrement: basisOut },
            feesBasisPaisa: { decrement: feeBasisOut },
          },
        });
        await tx.goldTransaction.create({
          data: {
            userId,
            type: 'SELL',
            goldUnits: quote.goldUnits,
            nprPaisa: quote.totalPaisa,
            feePaisa: quote.feePaisa,
            pricePerGramUnits: quote.pricePerGramUnits,
            sellOrderId: sale.id,
            journalId,
          },
        });
        await tx.withdrawal.create({
          data: { userId, sellOrderId: sale.id, bankAccountId, amountPaisa: quote.totalPaisa },
        });
        return tx.sellOrder.update({ where: { id: sale.id }, data: { journalId }, include: { withdrawal: true } });
      });
      return this.present(order);
    } catch (e) {
      if (isUniqueViolation(e)) {
        const raced = await this.find(userId, idempotencyKey);
        if (raced) return this.present(raced);
      }
      throw e;
    }
  }

  private find(userId: string, idempotencyKey: string): Promise<SellWithWithdrawal | null> {
    return this.prisma.sellOrder.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
      include: { withdrawal: true },
    });
  }

  private present(o: SellWithWithdrawal) {
    return {
      orderId: o.id,
      status: 'COMPLETED',
      goldGrams: gramsStr(o.goldUnits),
      pricePerGramNpr: priceStr(o.pricePerGramUnits),
      grossValueNpr: nprStr(o.grossPaisa),
      platformFeeNpr: nprStr(o.feePaisa),
      payoutNpr: nprStr(o.payoutPaisa),
      payout: o.withdrawal && { status: o.withdrawal.status, note: 'Paid to your bank account after processing.' },
      createdAt: o.createdAt,
    };
  }
}
