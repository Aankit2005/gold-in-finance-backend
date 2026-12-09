import { Injectable } from '@nestjs/common';
import { BuyLimits, DomainError, GOLD_SCALE, NPR_SCALE, parseRatePercent, parseScaled } from '../../common/money';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { SETTING_DEFS, validateSettingValue } from './settings.definitions';

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async getAll(): Promise<Record<string, string>> {
    const rows = await this.prisma.systemSetting.findMany();
    const stored: Record<string, string> = {};
    for (const row of rows) {
      stored[row.key] = row.value;
    }

    const result: Record<string, string> = {};
    for (const [key, def] of Object.entries(SETTING_DEFS)) {
      result[key] = def.default;
    }
    for (const [key, value] of Object.entries(stored)) {
      if (key in SETTING_DEFS) {
        result[key] = value;
      }
    }

    // FIN-03: Ensure effective legacy fee fallback is reflected for mode-specific buy fee settings
    // when they have not been explicitly persisted.
    const legacyBuyFee = stored['fee.buy_percent'];
    if (legacyBuyFee !== undefined) {
      if (stored['fee.buy_fixed_amount_percent'] === undefined) {
        result['fee.buy_fixed_amount_percent'] = legacyBuyFee;
      }
      if (stored['fee.buy_fixed_quantity_percent'] === undefined) {
        result['fee.buy_fixed_quantity_percent'] = legacyBuyFee;
      }
    }

    return result;
  }

  async get(key: string, tx?: Tx): Promise<string> {
    const client = tx ?? this.prisma;
    const row = await client.systemSetting.findUnique({ where: { key } });
    if (row?.value !== undefined) {
      return row.value;
    }

    // FIN-03: If mode-specific buy fee setting is not persisted, fall back to stored legacy fee.buy_percent
    if (key === 'fee.buy_fixed_amount_percent' || key === 'fee.buy_fixed_quantity_percent') {
      const legacyRow = await client.systemSetting.findUnique({ where: { key: 'fee.buy_percent' } });
      if (legacyRow?.value !== undefined) {
        return legacyRow.value;
      }
    }

    return SETTING_DEFS[key].default;
  }

  async getInt(key: string): Promise<number> {
    return Number(await this.get(key));
  }

  async getBool(key: string): Promise<boolean> {
    return (await this.get(key)) === 'true';
  }

  async getFeePpm(side: 'buy' | 'sell'): Promise<bigint> {
    return parseRatePercent(await this.get(`fee.${side}_percent`));
  }

  /**
   * Mode-specific fee lookup with safe legacy fallback.
   * If a mode-specific fee row exists in the database, use it.
   * If not, fallback to legacy fee.buy_percent.
   */
  async getBuyFeePpm(mode: 'MONEY' | 'GRAMS'): Promise<bigint> {
    const key = mode === 'MONEY' ? 'fee.buy_fixed_amount_percent' : 'fee.buy_fixed_quantity_percent';
    const row = await this.prisma.systemSetting.findUnique({ where: { key } });
    if (row?.value !== undefined) {
      return parseRatePercent(row.value);
    }
    // Fall back to legacy key (preserves any customized legacy value)
    return this.getFeePpm('buy');
  }

  async isPurchaseModeEnabled(mode: 'MONEY' | 'GRAMS'): Promise<boolean> {
    const key = mode === 'MONEY' ? 'purchase.fixed_amount.enabled' : 'purchase.fixed_quantity.enabled';
    return (await this.get(key)) === 'true';
  }

  async getBuyLimits(): Promise<BuyLimits> {
    const [minNpr, maxNpr, minGrams, maxGrams] = await Promise.all([
      this.get('limits.min_money_npr'),
      this.get('limits.max_money_npr'),
      this.get('limits.min_gold_grams'),
      this.get('limits.max_gold_grams'),
    ]);
    return {
      minMoneyPaisa: parseScaled(minNpr, NPR_SCALE),
      maxMoneyPaisa: parseScaled(maxNpr, NPR_SCALE),
      minGoldUnits: parseScaled(minGrams, GOLD_SCALE),
      maxGoldUnits: parseScaled(maxGrams, GOLD_SCALE),
    };
  }

  /**
   * Validates cross-setting limits relationships.
   * Ensures minimum is never greater than maximum.
   */
  async assertValidLimitsRelationship(key: string, proposedValue: string, tx?: Tx): Promise<void> {
    const client = tx ?? this.prisma;
    const fetch = async (k: string) => {
      if (k === key) return proposedValue;
      const row = await client.systemSetting.findUnique({ where: { key: k } });
      return row?.value ?? SETTING_DEFS[k].default;
    };

    if (key === 'limits.min_money_npr' || key === 'limits.max_money_npr') {
      const [minStr, maxStr] = await Promise.all([fetch('limits.min_money_npr'), fetch('limits.max_money_npr')]);
      const minPaisa = parseScaled(minStr, NPR_SCALE);
      const maxPaisa = parseScaled(maxStr, NPR_SCALE);
      if (minPaisa > maxPaisa) {
        throw new DomainError('INVALID_SETTING', 'Minimum purchase amount cannot exceed maximum purchase amount.');
      }
    }

    if (key === 'limits.min_gold_grams' || key === 'limits.max_gold_grams') {
      const [minStr, maxStr] = await Promise.all([fetch('limits.min_gold_grams'), fetch('limits.max_gold_grams')]);
      const minUnits = parseScaled(minStr, GOLD_SCALE);
      const maxUnits = parseScaled(maxStr, GOLD_SCALE);
      if (minUnits > maxUnits) {
        throw new DomainError('INVALID_SETTING', 'Minimum gold quantity cannot exceed maximum gold quantity.');
      }
    }
  }

  async set(key: string, value: string, actorId: string, tx?: Tx): Promise<string> {
    const normalised = validateSettingValue(key, value);
    await this.assertValidLimitsRelationship(key, normalised, tx);
    const client = tx ?? this.prisma;
    await client.systemSetting.upsert({
      where: { key },
      update: { value: normalised, updatedById: actorId },
      create: { key, value: normalised, updatedById: actorId },
    });
    return normalised;
  }
}
