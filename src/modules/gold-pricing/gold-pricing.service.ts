import { Injectable } from '@nestjs/common';
import type { GoldRate } from '@prisma/client';
import {
  DomainError,
  NPR_SCALE,
  RATE_PERCENT_SCALE,
  TOLA_GRAMS_UNITS,
  formatScaled,
  parseScaled,
  pricePerTolaToPricePerGram,
  trimDecimal,
} from '../../common/money';
import { gramsStr, nprStr, priceStr } from '../../common/utils/format';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { RateStatus, evaluateRate } from './rate-status';

const LARGE_CHANGE_PERCENT = 10n;

@Injectable()
export class GoldPricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  /** Admin publishes today's FENEGOSIDA rate. Effective immediately; kept forever as history. */
  async publishRate(perTolaNpr: string, actorId: string, confirmLargeChange: boolean, source = 'FENEGOSIDA_MANUAL') {
    const perTolaPaisa = parseScaled(perTolaNpr, NPR_SCALE, 'Rate');
    if (perTolaPaisa === 0n) throw new DomainError('INVALID_AMOUNT', 'Rate must be greater than zero.');

    const last = await this.prisma.goldRate.findFirst({ orderBy: { effectiveFrom: 'desc' } });
    if (last && !confirmLargeChange) {
      const diff = perTolaPaisa > last.perTolaPaisa ? perTolaPaisa - last.perTolaPaisa : last.perTolaPaisa - perTolaPaisa;
      if (diff * 100n > last.perTolaPaisa * LARGE_CHANGE_PERCENT) {
        throw new DomainError(
          'LARGE_PRICE_CHANGE',
          `New rate differs from the last rate (NPR ${nprStr(last.perTolaPaisa)}) by more than ${LARGE_CHANGE_PERCENT}%. Re-send with confirmLargeChange=true if this is correct.`,
        );
      }
    }

    const rate = await this.prisma.goldRate.create({
      data: {
        perTolaPaisa,
        perGramUnits: pricePerTolaToPricePerGram(perTolaPaisa),
        tolaGramsUnits: TOLA_GRAMS_UNITS,
        source,
        effectiveFrom: new Date(),
        publishedById: actorId,
      },
    });
    await this.audit.log({
      actorId,
      action: 'GOLD_RATE_PUBLISHED',
      entityType: 'GoldRate',
      entityId: rate.id,
      metadata: { perTolaNpr: nprStr(perTolaPaisa), source },
    });
    return this.view(rate, null, undefined);
  }

  async latest(): Promise<GoldRate | null> {
    return this.prisma.goldRate.findFirst({ orderBy: { effectiveFrom: 'desc' } });
  }

  private async status(rate: GoldRate | null): Promise<RateStatus> {
    const [maxAge, paused] = await Promise.all([
      this.settings.getInt('pricing.max_rate_age_hours'),
      this.settings.getBool('trading.paused'),
    ]);
    return evaluateRate(rate, new Date(), maxAge, paused);
  }

  /** The rate every quote must use. Throws if trading is currently unavailable. */
  async getTradableRate(): Promise<GoldRate> {
    const rate = await this.latest();
    const status = await this.status(rate);
    if (!rate || !status.tradable) {
      const messages = {
        NO_RATE: 'No gold rate has been published yet.',
        RATE_TOO_OLD: 'Trading is paused until today\'s gold rate is published.',
        TRADING_PAUSED: 'Trading is temporarily paused.',
      } as const;
      throw new DomainError('TRADING_UNAVAILABLE', messages[status.blockedReason ?? 'NO_RATE']);
    }
    return rate;
  }

  /** Public view of the current rate, including the carried-forward notice. */
  async currentView() {
    const [rows, status] = await Promise.all([
      this.prisma.goldRate.findMany({ orderBy: { effectiveFrom: 'desc' }, take: 2 }),
      this.latest().then((r) => this.status(r)),
    ]);
    const [current, previous] = rows;
    if (!current) return { available: false, tradable: false, notice: 'No gold rate has been published yet.' };
    return this.view(current, previous ?? null, status);
  }

  async history(limit: number) {
    const rows = await this.prisma.goldRate.findMany({ orderBy: { effectiveFrom: 'desc' }, take: limit });
    return rows.map((r) => ({
      id: r.id,
      pricePerTolaNpr: nprStr(r.perTolaPaisa),
      pricePerGramNpr: priceStr(r.perGramUnits),
      purity: r.purity,
      source: r.source,
      publishedAt: r.effectiveFrom,
      demo: r.source.startsWith('DEMO'),
    }));
  }

  /** Public purchase policy metadata for web and mobile clients. */
  async getPurchasePolicy() {
    const [
      fixedAmountEnabled,
      fixedQuantityEnabled,
      fixedAmountFeePpm,
      fixedQuantityFeePpm,
      limits,
      tradingPaused,
    ] = await Promise.all([
      this.settings.isPurchaseModeEnabled('MONEY'),
      this.settings.isPurchaseModeEnabled('GRAMS'),
      this.settings.getBuyFeePpm('MONEY'),
      this.settings.getBuyFeePpm('GRAMS'),
      this.settings.getBuyLimits(),
      this.settings.getBool('trading.paused'),
    ]);

    const isTradable = !tradingPaused;

    return {
      tradingPaused,
      fixedAmount: {
        enabled: isTradable && fixedAmountEnabled,
        feePercent: trimDecimal(formatScaled(fixedAmountFeePpm, RATE_PERCENT_SCALE)),
        minAmountNpr: nprStr(limits.minMoneyPaisa),
        maxAmountNpr: nprStr(limits.maxMoneyPaisa),
        maxGoldGrams: gramsStr(limits.maxGoldUnits),
      },
      fixedQuantity: {
        enabled: isTradable && fixedQuantityEnabled,
        feePercent: trimDecimal(formatScaled(fixedQuantityFeePpm, RATE_PERCENT_SCALE)),
        minGoldGrams: limits.minGoldUnits !== undefined ? gramsStr(limits.minGoldUnits) : '0.001000000000',
        maxGoldGrams: gramsStr(limits.maxGoldUnits),
        minPayableNpr: nprStr(limits.minMoneyPaisa),
        maxPayableNpr: nprStr(limits.maxMoneyPaisa),
      },
    };
  }

  private view(rate: GoldRate, previous: GoldRate | null, status?: RateStatus) {
    const change = previous ? rate.perTolaPaisa - previous.perTolaPaisa : null;
    let notice: string | null = null;
    if (status?.carriedForward) {
      notice = `Today's FENEGOSIDA rate has not been published yet. Showing the last published rate (${rate.effectiveFrom.toISOString()}).`;
    }
    if (status && !status.tradable) {
      notice = status.blockedReason === 'TRADING_PAUSED' ? 'Trading is temporarily paused.' : 'Trading is paused until a fresh rate is published.';
    }
    return {
      available: true,
      tradable: status?.tradable ?? true,
      tradingBlockedReason: status?.blockedReason ?? null,
      purity: rate.purity,
      pricePerTolaNpr: nprStr(rate.perTolaPaisa),
      pricePerGramNpr: priceStr(rate.perGramUnits),
      changeSincePreviousPerTolaNpr: change === null ? null : nprStr(change),
      source: rate.source,
      publishedAt: rate.effectiveFrom,
      carriedForward: status?.carriedForward ?? false,
      ageHours: status ? Math.round(status.ageHours * 10) / 10 : 0,
      notice,
      demo: rate.source.startsWith('DEMO'),
      disclaimer: 'Reference rate. The exact price and amount you pay are shown on your quote.',
    };
  }
}
