import { DomainError, GOLD_SCALE, NPR_SCALE, parseRatePercent, parseScaled } from '../../common/money';

export type SettingType = 'percent' | 'npr' | 'grams' | 'int' | 'bool';

export const SETTING_DEFS: Record<string, { default: string; type: SettingType; description: string }> = {
  'purchase.fixed_amount.enabled': { default: 'true', type: 'bool', description: 'Enable fixed-amount (budget) gold purchases' },
  'purchase.fixed_quantity.enabled': { default: 'true', type: 'bool', description: 'Enable fixed-quantity (grams/tola) gold purchases' },
  'fee.buy_fixed_amount_percent': { default: '5', type: 'percent', description: 'Platform fee on fixed-amount purchases (%)' },
  'fee.buy_fixed_quantity_percent': { default: '5', type: 'percent', description: 'Platform fee on fixed-quantity purchases (%)' },
  'fee.buy_percent': { default: '5', type: 'percent', description: 'Legacy platform fee on purchases (%)' },
  'fee.sell_percent': { default: '0', type: 'percent', description: 'Platform fee on sales (%)' },
  'limits.min_money_npr': { default: '20', type: 'npr', description: 'Minimum purchase (NPR)' },
  'limits.max_money_npr': { default: '1000000', type: 'npr', description: 'Maximum purchase per transaction (NPR)' },
  'limits.min_gold_grams': { default: '0.001', type: 'grams', description: 'Minimum gold per purchase (grams)' },
  'limits.max_gold_grams': { default: '1000', type: 'grams', description: 'Maximum gold per purchase (grams)' },
  'pricing.max_rate_age_hours': { default: '72', type: 'int', description: 'Trading pauses if the latest rate is older than this' },
  'pricing.quote_ttl_seconds': { default: '120', type: 'int', description: 'How long a quote stays valid' },
  'payments.window_minutes': { default: '15', type: 'int', description: 'Time allowed to complete a payment' },
  'trading.paused': { default: 'false', type: 'bool', description: 'Emergency switch: pause all buying and selling' },
  'redemption.enabled': { default: 'true', type: 'bool', description: 'Accept physical gold requests (turn off until legal/supplier arrangements are confirmed)' },
  'redemption.min_grams': { default: '5', type: 'grams', description: 'Minimum physical gold request (grams)' },
  'kyc.documents_required': { default: 'true', type: 'bool', description: 'Require ID photos and a selfie before KYC can be submitted' },
  'kyc.required': { default: 'true', type: 'bool', description: 'Require approved KYC before trading' },
};

/** Validates and normalises a setting value. Throws DomainError('INVALID_SETTING') if wrong. */
export function validateSettingValue(key: string, raw: string): string {
  const def = SETTING_DEFS[key];
  if (!def) throw new DomainError('INVALID_SETTING', `Unknown setting "${key}".`);
  const value = String(raw).trim();
  try {
    switch (def.type) {
      case 'percent':
        parseRatePercent(value);
        break;
      case 'npr':
        parseScaled(value, NPR_SCALE, key);
        break;
      case 'grams':
        parseScaled(value, GOLD_SCALE, key);
        break;
      case 'int':
        if (!/^[1-9]\d{0,6}$/.test(value)) throw new Error('must be a positive whole number');
        break;
      case 'bool':
        if (value !== 'true' && value !== 'false') throw new Error('must be "true" or "false"');
        break;
    }
  } catch (e) {
    throw new DomainError('INVALID_SETTING', `Invalid value for ${key}: ${(e as Error).message}`);
  }
  return value;
}
