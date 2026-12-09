import { Injectable } from '@nestjs/common';
import {
  DomainError,
  GOLD_SCALE,
  formatScaled,
  parseScaled,
  presentBuyQuote,
  presentSellQuote,
  quoteBuyByGrams,
  quoteBuyByMoney,
  quoteSellByGrams,
  quoteSellByMoney,
  tolaUnitsToGoldUnits,
} from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { SettingsService } from '../settings/settings.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';
import { CreateQuoteDto } from './dto/quote.dto';

/**
 * Quotes freeze the price, fee and amounts. The backend recomputes everything here;
 * numbers sent by any client are never trusted.
 */
@Injectable()
export class QuotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: GoldPricingService,
    private readonly settings: SettingsService,
    private readonly eligibility: TradeEligibilityService,
  ) {}

  private async expiry(): Promise<Date> {
    return new Date(Date.now() + (await this.settings.getInt('pricing.quote_ttl_seconds')) * 1000);
  }

  async createBuyQuote(userId: string, dto: CreateQuoteDto) {
    if (dto.mode === 'MONEY' && dto.unit) {
      throw new DomainError('INVALID_AMOUNT', 'unit is not allowed when mode is MONEY.');
    }

    await this.eligibility.assertCanTrade(userId);
    const isEnabled = await this.settings.isPurchaseModeEnabled(dto.mode);
    if (!isEnabled) {
      const modeLabel = dto.mode === 'MONEY' ? 'Fixed-amount' : 'Fixed-quantity';
      throw new DomainError('MODE_DISABLED', `${modeLabel} gold purchases are temporarily disabled.`);
    }

    const rate = await this.pricing.getTradableRate();
    const [limits, feePpm] = await Promise.all([
      this.settings.getBuyLimits(),
      this.settings.getBuyFeePpm(dto.mode),
    ]);
    const input = { pricePerGramUnits: rate.perGramUnits, feePpm, limits };

    let gramsAmount = dto.amount;
    if (dto.mode === 'GRAMS' && dto.unit === 'TOLA') {
      // Parse tola input into 12-decimal scaled integer units and convert to gold units (1e-12 g)
      const tolaUnits = parseScaled(dto.amount, GOLD_SCALE, 'Tola quantity');
      const goldUnits = tolaUnitsToGoldUnits(tolaUnits);
      gramsAmount = formatScaled(goldUnits, GOLD_SCALE);
    }

    const q = dto.mode === 'MONEY'
      ? quoteBuyByMoney({ ...input, amountNpr: dto.amount })
      : quoteBuyByGrams({ ...input, grams: gramsAmount });

    const expiresAt = await this.expiry();
    const row = await this.prisma.goldQuote.create({
      data: {
        userId,
        side: 'BUY',
        mode: dto.mode,
        rateId: rate.id,
        pricePerGramUnits: q.pricePerGramUnits,
        feePpm: q.feePpm,
        goldUnits: q.goldUnits,
        grossPaisa: q.goldValuePaisa,
        feePaisa: q.feePaisa,
        totalPaisa: q.totalPayablePaisa,
        expiresAt,
      },
    });
    return {
      quoteId: row.id,
      side: 'BUY',
      expiresAt,
      ...presentBuyQuote(q),
      rateSource: rate.source,
      demo: rate.source.startsWith('DEMO'),
    };
  }

  async createSellQuote(userId: string, dto: CreateQuoteDto) {
    if (dto.mode === 'MONEY' && dto.unit) {
      throw new DomainError('INVALID_AMOUNT', 'unit is not allowed when mode is MONEY.');
    }
    if (dto.mode === 'GRAMS' && dto.unit === 'TOLA') {
      throw new DomainError('INVALID_AMOUNT', 'TOLA unit is not supported for gold sales. Please specify quantity in GRAMS.');
    }

    await this.eligibility.assertCanTrade(userId);
    const rate = await this.pricing.getTradableRate();
    const feePpm = await this.settings.getFeePpm('sell');
    const input = { pricePerGramUnits: rate.perGramUnits, feePpm };
    const q = dto.mode === 'GRAMS' ? quoteSellByGrams({ ...input, grams: dto.amount }) : quoteSellByMoney({ ...input, payoutNpr: dto.amount });

    // Early, friendly check. The authoritative check happens under a row lock when the order is placed.
    const wallet = await this.prisma.goldWallet.findUnique({ where: { userId } });
    if (!wallet || wallet.availableUnits < q.goldUnits) {
      throw new DomainError('INSUFFICIENT_GOLD', 'You do not own enough gold for this sale.');
    }

    const expiresAt = await this.expiry();
    const row = await this.prisma.goldQuote.create({
      data: {
        userId,
        side: 'SELL',
        mode: dto.mode,
        rateId: rate.id,
        pricePerGramUnits: q.pricePerGramUnits,
        feePpm: q.feePpm,
        goldUnits: q.goldUnits,
        grossPaisa: q.grossValuePaisa,
        feePaisa: q.feePaisa,
        totalPaisa: q.payoutPaisa,
        expiresAt,
      },
    });
    return { quoteId: row.id, side: 'SELL', expiresAt, ...presentSellQuote(q), rateSource: rate.source, demo: rate.source.startsWith('DEMO') };
  }
}
