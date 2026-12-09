import { DomainError } from './errors';
import { GOLD_PRICE_DIVISOR, GOLD_SCALE, NPR_SCALE, PPM, PRICE_SCALE } from './constants';
import { ceilDiv, floorDiv } from './bigint-math';
import { formatNprPlain, formatScaled, parseScaled, trimDecimal } from './decimal-string';
import { goldUnitsToTolaUnits } from './tola';

/*
 * ROUNDING RULES (the only place they are defined):
 *   - Gold allocated to a customer ........ rounded DOWN
 *   - Value a customer pays for given gold  rounded UP
 *   - Fees ................................ rounded UP
 *   - Value a customer receives on a sale . rounded DOWN
 *   - Gold taken from a customer to reach a target payout .. rounded UP
 * Every rule favours the platform by at most one smallest unit, and never the other way.
 * Fees are charged exactly once, here.
 */

/** Configurable limits (loaded from system_settings, never hardcoded). */
export interface BuyLimits {
  minMoneyPaisa: bigint;
  maxMoneyPaisa: bigint;
  /** Primary or secondary minimum gold per transaction. */
  minGoldUnits?: bigint;
  /** Secondary cap on gold per transaction. */
  maxGoldUnits: bigint;
}

export interface BuyQuote {
  mode: 'MONEY' | 'GRAMS';
  pricePerGramUnits: bigint;
  feePpm: bigint;
  totalPayablePaisa: bigint;
  feePaisa: bigint;
  /** Value allocated to gold (total - fee for MONEY mode; gold value for GRAMS mode). */
  goldValuePaisa: bigint;
  goldUnits: bigint;
}

export interface SellQuote {
  pricePerGramUnits: bigint;
  feePpm: bigint;
  goldUnits: bigint;
  grossValuePaisa: bigint;
  feePaisa: bigint;
  payoutPaisa: bigint;
}

function assertPrice(pricePerGramUnits: bigint): void {
  if (pricePerGramUnits <= 0n) {
    throw new DomainError('INVALID_PRICE', 'No valid gold price is available.');
  }
}

function assertFee(feePpm: bigint): void {
  if (feePpm < 0n || feePpm >= PPM) {
    throw new DomainError('INVALID_FEE_RATE', 'Fee rate is misconfigured.');
  }
}

function assertMoneyLimits(totalPaisa: bigint, limits: BuyLimits): void {
  if (totalPaisa < limits.minMoneyPaisa) {
    throw new DomainError(
      'BELOW_MIN_AMOUNT',
      `Minimum purchase amount is NPR ${formatNprPlain(limits.minMoneyPaisa)}.`,
    );
  }
  if (totalPaisa > limits.maxMoneyPaisa) {
    throw new DomainError(
      'ABOVE_MAX_AMOUNT',
      `Maximum purchase amount is NPR ${formatNprPlain(limits.maxMoneyPaisa)} per transaction.`,
    );
  }
}

function assertMaxGoldLimit(goldUnits: bigint, limits: BuyLimits): void {
  if (goldUnits > limits.maxGoldUnits) {
    throw new DomainError(
      'ABOVE_MAX_GOLD',
      `Maximum purchase quantity is ${trimDecimal(formatScaled(limits.maxGoldUnits, GOLD_SCALE))} grams per transaction.`,
    );
  }
}

function assertGoldLimit(goldUnits: bigint, limits: BuyLimits): void {
  if (limits.minGoldUnits !== undefined && goldUnits < limits.minGoldUnits) {
    throw new DomainError(
      'BELOW_MIN_GOLD',
      `Minimum purchase quantity is ${trimDecimal(formatScaled(limits.minGoldUnits, GOLD_SCALE))} grams per transaction.`,
    );
  }
  assertMaxGoldLimit(goldUnits, limits);
}

/** Mode A: customer enters the total NPR they will pay. The fee is taken out of it. */
export function quoteBuyByMoney(input: {
  amountNpr: string;
  pricePerGramUnits: bigint;
  feePpm: bigint;
  limits: BuyLimits;
}): BuyQuote {
  const { pricePerGramUnits, feePpm, limits } = input;
  assertPrice(pricePerGramUnits);
  assertFee(feePpm);

  const total = parseScaled(input.amountNpr, NPR_SCALE, 'Amount');
  assertMoneyLimits(total, limits);

  const fee = ceilDiv(total * feePpm, PPM);
  const net = total - fee;
  const goldUnits = floorDiv(net * GOLD_PRICE_DIVISOR, pricePerGramUnits);
  if (goldUnits === 0n) {
    throw new DomainError('GOLD_AMOUNT_TOO_SMALL', 'Amount is too small to buy any gold.');
  }
  // Mode A enforces maximum gold limit only (does NOT enforce minGoldUnits)
  assertMaxGoldLimit(goldUnits, limits);

  return {
    mode: 'MONEY',
    pricePerGramUnits,
    feePpm,
    totalPayablePaisa: total,
    feePaisa: fee,
    goldValuePaisa: net,
    goldUnits,
  };
}

/** Mode B: customer enters grams. The fee is added on top of the gold value. */
export function quoteBuyByGrams(input: {
  grams: string;
  pricePerGramUnits: bigint;
  feePpm: bigint;
  limits: BuyLimits;
}): BuyQuote {
  const { pricePerGramUnits, feePpm, limits } = input;
  assertPrice(pricePerGramUnits);
  assertFee(feePpm);

  const goldUnits = parseScaled(input.grams, GOLD_SCALE, 'Gold quantity');
  if (goldUnits === 0n) {
    throw new DomainError('INVALID_AMOUNT', 'Gold quantity must be greater than zero.');
  }
  assertGoldLimit(goldUnits, limits);

  const value = ceilDiv(goldUnits * pricePerGramUnits, GOLD_PRICE_DIVISOR);
  const fee = ceilDiv(value * feePpm, PPM);
  const total = value + fee;
  assertMoneyLimits(total, limits);

  return {
    mode: 'GRAMS',
    pricePerGramUnits,
    feePpm,
    totalPayablePaisa: total,
    feePaisa: fee,
    goldValuePaisa: value,
    goldUnits,
  };
}

/** Sell by grams. `feePpm` is the sell-side fee (may be 0). */
export function quoteSellByGrams(input: {
  grams: string;
  pricePerGramUnits: bigint;
  feePpm: bigint;
}): SellQuote {
  const { pricePerGramUnits, feePpm } = input;
  assertPrice(pricePerGramUnits);
  assertFee(feePpm);

  const goldUnits = parseScaled(input.grams, GOLD_SCALE, 'Gold quantity');
  if (goldUnits === 0n) {
    throw new DomainError('INVALID_AMOUNT', 'Gold quantity must be greater than zero.');
  }
  return sellFromUnits(goldUnits, pricePerGramUnits, feePpm);
}

/** Sell by target payout: finds the least gold whose payout is at least `payoutNpr`. */
export function quoteSellByMoney(input: {
  payoutNpr: string;
  pricePerGramUnits: bigint;
  feePpm: bigint;
}): SellQuote {
  const { pricePerGramUnits, feePpm } = input;
  assertPrice(pricePerGramUnits);
  assertFee(feePpm);

  const payout = parseScaled(input.payoutNpr, NPR_SCALE, 'Amount');
  if (payout === 0n) {
    throw new DomainError('INVALID_AMOUNT', 'Amount must be greater than zero.');
  }
  const gross = ceilDiv(payout * PPM, PPM - feePpm);
  const goldUnits = ceilDiv(gross * GOLD_PRICE_DIVISOR, pricePerGramUnits);
  return sellFromUnits(goldUnits, pricePerGramUnits, feePpm);
}

function sellFromUnits(goldUnits: bigint, pricePerGramUnits: bigint, feePpm: bigint): SellQuote {
  const gross = floorDiv(goldUnits * pricePerGramUnits, GOLD_PRICE_DIVISOR);
  if (gross === 0n) {
    throw new DomainError('GOLD_AMOUNT_TOO_SMALL', 'Quantity is too small to sell.');
  }
  const fee = ceilDiv(gross * feePpm, PPM);
  return {
    pricePerGramUnits,
    feePpm,
    goldUnits,
    grossValuePaisa: gross,
    feePaisa: fee,
    payoutPaisa: gross - fee,
  };
}

/* ---- Presentation: exact decimal strings for APIs / UI. Never JSON-serialise BigInts. ---- */

export function presentBuyQuote(q: BuyQuote) {
  return {
    mode: q.mode,
    pricePerGramNpr: formatScaled(q.pricePerGramUnits, PRICE_SCALE),
    totalPayableNpr: formatScaled(q.totalPayablePaisa, NPR_SCALE),
    platformFeeNpr: formatScaled(q.feePaisa, NPR_SCALE),
    goldValueNpr: formatScaled(q.goldValuePaisa, NPR_SCALE),
    goldGrams: formatScaled(q.goldUnits, GOLD_SCALE),
    goldTola: formatScaled(goldUnitsToTolaUnits(q.goldUnits), GOLD_SCALE),
  };
}

export function presentSellQuote(q: SellQuote) {
  return {
    pricePerGramNpr: formatScaled(q.pricePerGramUnits, PRICE_SCALE),
    goldGrams: formatScaled(q.goldUnits, GOLD_SCALE),
    grossValueNpr: formatScaled(q.grossValuePaisa, NPR_SCALE),
    platformFeeNpr: formatScaled(q.feePaisa, NPR_SCALE),
    payoutNpr: formatScaled(q.payoutPaisa, NPR_SCALE),
  };
}
