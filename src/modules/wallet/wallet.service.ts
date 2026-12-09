import { Injectable } from '@nestjs/common';
import { GOLD_PRICE_DIVISOR, GOLD_SCALE, formatScaled, goldUnitsToTolaUnits, quoteSellByGrams } from '../../common/money';
import { gramsStr, nprStr } from '../../common/utils/format';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { LedgerService } from '../ledger/ledger.service';
import { SettingsService } from '../settings/settings.service';

@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly pricing: GoldPricingService,
    private readonly settings: SettingsService,
  ) {}

  /** Called inside the registration transaction. */
  async createForUser(tx: Tx, userId: string): Promise<void> {
    await tx.goldWallet.create({ data: { userId } });
    await this.ledger.ensureCustomerGoldAccount(tx, userId);
  }

  async summary(userId: string) {
    const wallet = await this.prisma.goldWallet.findUnique({ where: { userId } });
    const available = wallet?.availableUnits ?? 0n;
    const reserved = wallet?.reservedUnits ?? 0n;
    const units = available + reserved; // everything the customer owns
    const costBasis = wallet?.costBasisPaisa ?? 0n;
    const feesBasis = wallet?.feesBasisPaisa ?? 0n;
    const totalInvestedPaisa = costBasis + feesBasis;

    const rows = await this.prisma.goldRate.findMany({ orderBy: { effectiveFrom: 'desc' }, take: 2 });
    const [current, previous] = rows;
    const base = {
      goldGrams: gramsStr(units),
      availableGrams: gramsStr(available),
      reservedGrams: gramsStr(reserved),
      goldTola: formatScaled(goldUnitsToTolaUnits(units), GOLD_SCALE),
      investedNpr: nprStr(totalInvestedPaisa),
      feesPaidNpr: nprStr(feesBasis),
    };
    if (!current) return { ...base, valuation: null };

    // Value holdings at the SELL price (what the customer could actually cash out), not the buy price.
    const grossValue = (units * current.perGramUnits) / GOLD_PRICE_DIVISOR;

    // Price gain/loss: gross gold value minus gold acquisition cost basis (excluding purchase and sell fees)
    const priceDiffPaisa = grossValue - costBasis;
    // Rounding rule: If the absolute priceGainLoss is <= 1 paisa, return zero.
    const priceGainLossPaisa = priceDiffPaisa >= -1n && priceDiffPaisa <= 1n ? 0n : priceDiffPaisa;

    let cashOut = 0n;
    if (units > 0n) {
      try {
        cashOut = quoteSellByGrams({
          grams: formatScaled(units, GOLD_SCALE),
          pricePerGramUnits: current.perGramUnits,
          feePpm: await this.settings.getFeePpm('sell'),
        }).payoutPaisa;
      } catch {
        cashOut = 0n; // dust too small to sell
      }
    }
    const totalReturnPaisa = cashOut - totalInvestedPaisa;
    const todayChange = previous ? ((current.perGramUnits - previous.perGramUnits) * units) / GOLD_PRICE_DIVISOR : null;

    return {
      ...base,
      valuation: {
        estimatedMarketValueNpr: nprStr(grossValue),
        estimatedCashOutNpr: nprStr(cashOut),
        priceGainLossNpr: nprStr(priceGainLossPaisa),
        totalReturnNpr: nprStr(totalReturnPaisa),
        profitLossNpr: nprStr(totalReturnPaisa),
        changeSinceLastRateNpr: todayChange === null ? null : nprStr(todayChange),
        note: 'Estimated value is not a guaranteed cash-out amount. Cash-out is shown after fees at the current rate.',
        rateSource: current.source,
        ratePublishedAt: current.effectiveFrom,
        demo: current.source.startsWith('DEMO'),
      },
    };
  }

  async transactions(userId: string, page: number, limit: number) {
    const [items, total] = await Promise.all([
      this.prisma.goldTransaction.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.goldTransaction.count({ where: { userId } }),
    ]);
    return {
      page,
      limit,
      total,
      items: items.map((t) => ({
        id: t.id,
        type: t.type,
        goldGrams: gramsStr(t.goldUnits),
        amountNpr: nprStr(t.nprPaisa),
        feeNpr: nprStr(t.feePaisa),
        pricePerGramNpr: formatScaled(t.pricePerGramUnits, 4),
        createdAt: t.createdAt,
      })),
    };
  }
}
