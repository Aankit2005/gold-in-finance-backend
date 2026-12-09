import {
  BuyLimits,
  DomainError,
  GOLD_PRICE_DIVISOR,
  formatScaled,
  groupIndian,
  parseRatePercent,
  parseScaled,
  presentBuyQuote,
  presentSellQuote,
  pricePerGramToPricePerTola,
  pricePerTolaToPricePerGram,
  quoteBuyByGrams,
  quoteBuyByMoney,
  quoteSellByGrams,
  quoteSellByMoney,
  goldUnitsToTolaUnits,
  tolaUnitsToGoldUnits,
} from './index';

// Illustrative values from the blueprint. NOT real Nepal prices.
const PRICE_75K = 750_000_000n; // NPR 75,000.0000 per gram
const FEE_5 = parseRatePercent('5');
const LIMITS: BuyLimits = {
  minMoneyPaisa: 2_000n, // NPR 20
  maxMoneyPaisa: 100_000_000n, // NPR 10,00,000
  maxGoldUnits: 1_000n * 10n ** 12n, // 1,000 g
};

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return 'NO_ERROR';
}
function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return '';
}

describe('decimal parsing and formatting', () => {
  it('parses valid decimal strings exactly', () => {
    expect(parseScaled('20', 2)).toBe(2000n);
    expect(parseScaled('20.5', 2)).toBe(2050n);
    expect(parseScaled('0.000253333333', 12)).toBe(253_333_333n);
    expect(parseScaled(' 7 ', 2)).toBe(700n);
  });

  it('rejects unsafe or invalid input', () => {
    for (const bad of ['-5', '1e3', 'abc', '', ' ', '5.', '.5', '1,000', '1.234', '--1']) {
      expect(codeOf(() => parseScaled(bad, 2))).toBe('INVALID_AMOUNT');
    }
    expect(codeOf(() => parseScaled(20 as unknown as string, 2))).toBe('INVALID_AMOUNT');
    expect(codeOf(() => parseScaled(null, 2))).toBe('INVALID_AMOUNT');
  });

  it('parses fee percentages and rejects >= 100%', () => {
    expect(parseRatePercent('5')).toBe(50_000n);
    expect(parseRatePercent('2.5')).toBe(25_000n);
    expect(parseRatePercent('0')).toBe(0n);
    expect(codeOf(() => parseRatePercent('100'))).toBe('INVALID_FEE_RATE');
    expect(codeOf(() => parseRatePercent('x'))).toBe('INVALID_FEE_RATE');
  });

  it('formats exactly', () => {
    expect(formatScaled(1900n, 2)).toBe('19.00');
    expect(formatScaled(5n, 2)).toBe('0.05');
    expect(formatScaled(253_333_333n, 12)).toBe('0.000253333333');
    expect(groupIndian('1000000')).toBe('10,00,000');
    expect(groupIndian('20')).toBe('20');
    expect(groupIndian('12345')).toBe('12,345');
  });
});

describe('blueprint example: buy NPR 20 at NPR 75,000/g with 5% fee', () => {
  const q = quoteBuyByMoney({ amountNpr: '20', pricePerGramUnits: PRICE_75K, feePpm: FEE_5, limits: LIMITS });

  it('matches the blueprint numbers', () => {
    expect(presentBuyQuote(q)).toEqual({
      mode: 'MONEY',
      pricePerGramNpr: '75000.0000',
      totalPayableNpr: '20.00',
      platformFeeNpr: '1.00',
      goldValueNpr: '19.00',
      goldGrams: '0.000253333333',
      goldTola: '0.000021719615',
    });
  });

  it('never allocates more gold than was paid for', () => {
    expect(q.goldUnits * q.pricePerGramUnits <= q.goldValuePaisa * GOLD_PRICE_DIVISOR).toBe(true);
  });
});

describe('buy in money', () => {
  it('rejects below minimum with the specified message', () => {
    const run = () =>
      quoteBuyByMoney({ amountNpr: '10', pricePerGramUnits: PRICE_75K, feePpm: FEE_5, limits: LIMITS });
    expect(codeOf(run)).toBe('BELOW_MIN_AMOUNT');
    expect(messageOf(run)).toBe('Minimum purchase amount is NPR 20.');
  });

  it('rejects above maximum, accepts the exact boundaries', () => {
    const base = { pricePerGramUnits: PRICE_75K, feePpm: FEE_5, limits: LIMITS };
    expect(codeOf(() => quoteBuyByMoney({ ...base, amountNpr: '1000000.01' }))).toBe('ABOVE_MAX_AMOUNT');
    expect(codeOf(() => quoteBuyByMoney({ ...base, amountNpr: '1000000' }))).toBe('NO_ERROR');
    expect(codeOf(() => quoteBuyByMoney({ ...base, amountNpr: '20' }))).toBe('NO_ERROR');
    expect(codeOf(() => quoteBuyByMoney({ ...base, amountNpr: '19.99' }))).toBe('BELOW_MIN_AMOUNT');
  });

  it('rejects negative, malformed and over-precise amounts', () => {
    const base = { pricePerGramUnits: PRICE_75K, feePpm: FEE_5, limits: LIMITS };
    for (const bad of ['-20', 'abc', '20.123', '1e2']) {
      expect(codeOf(() => quoteBuyByMoney({ ...base, amountNpr: bad }))).toBe('INVALID_AMOUNT');
    }
  });

  it('rounds the fee UP to the next paisa', () => {
    // NPR 20.10 * 5% = 1.005 -> 1.01
    const q = quoteBuyByMoney({ amountNpr: '20.10', pricePerGramUnits: PRICE_75K, feePpm: FEE_5, limits: LIMITS });
    expect(formatScaled(q.feePaisa, 2)).toBe('1.01');
    expect(formatScaled(q.goldValuePaisa, 2)).toBe('19.09');
    expect(q.feePaisa + q.goldValuePaisa).toBe(q.totalPayablePaisa);
  });

  it('refuses to quote without a valid price', () => {
    expect(
      codeOf(() => quoteBuyByMoney({ amountNpr: '20', pricePerGramUnits: 0n, feePpm: FEE_5, limits: LIMITS })),
    ).toBe('INVALID_PRICE');
  });

  it('Mode A: accepts purchases producing less than minGoldUnits as long as budget is valid', () => {
    // 0.001 g minimum gold quantity configured in limits
    const limitsWithMinGold: BuyLimits = { ...LIMITS, minGoldUnits: 1_000_000_000n };
    // At NPR 75,000/g, NPR 20 gives 0.000253333333 g (< 0.001 g)
    const q = quoteBuyByMoney({ amountNpr: '20', pricePerGramUnits: PRICE_75K, feePpm: FEE_5, limits: limitsWithMinGold });
    expect(q.goldUnits).toBe(253_333_333n); // exactly 0.000253333333 g
    expect(q.goldUnits < limitsWithMinGold.minGoldUnits!).toBe(true);
    expect(q.goldUnits > 0n).toBe(true);
    expect(q.totalPayablePaisa).toBe(2000n);
  });

  it('Mode A: enforces maximum gold limit if derived gold exceeds maxGoldUnits', () => {
    // 1 gram max cap
    const limitsWithLowMax: BuyLimits = { ...LIMITS, maxGoldUnits: 1_000_000_000_000n };
    // Low gold rate: NPR 1,000/g (100_000_000n units), purchase NPR 50,000 -> net NPR 47,500 buys 47.5 g (> 1 g)
    const lowRate = 10_000_000n; // NPR 1,000/g
    expect(codeOf(() => quoteBuyByMoney({ amountNpr: '50000', pricePerGramUnits: lowRate, feePpm: FEE_5, limits: limitsWithLowMax }))).toBe('ABOVE_MAX_GOLD');
  });
});

describe('buy in grams', () => {
  it('matches the blueprint: 1 g at NPR 75,000 with 5% fee', () => {
    const q = quoteBuyByGrams({ grams: '1', pricePerGramUnits: PRICE_75K, feePpm: FEE_5, limits: LIMITS });
    const p = presentBuyQuote(q);
    expect(p.goldValueNpr).toBe('75000.00');
    expect(p.platformFeeNpr).toBe('3750.00');
    expect(p.totalPayableNpr).toBe('78750.00');
    expect(p.goldGrams).toBe('1.000000000000');
  });

  it('enforces the gram cap and the money limits', () => {
    const base = { pricePerGramUnits: PRICE_75K, feePpm: FEE_5, limits: LIMITS };
    expect(codeOf(() => quoteBuyByGrams({ ...base, grams: '1000.000000000001' }))).toBe('ABOVE_MAX_GOLD');
    // 100 g at 75k = NPR 75,00,000 -> over the NPR cap even though under 1,000 g
    expect(codeOf(() => quoteBuyByGrams({ ...base, grams: '100' }))).toBe('ABOVE_MAX_AMOUNT');
    // too little gold to reach NPR 20
    expect(codeOf(() => quoteBuyByGrams({ ...base, grams: '0.0001' }))).toBe('BELOW_MIN_AMOUNT');
    expect(codeOf(() => quoteBuyByGrams({ ...base, grams: '0' }))).toBe('INVALID_AMOUNT');
    expect(codeOf(() => quoteBuyByGrams({ ...base, grams: '-1' }))).toBe('INVALID_AMOUNT');
    expect(codeOf(() => quoteBuyByGrams({ ...base, grams: '1.1234567890123' }))).toBe('INVALID_AMOUNT');

    // Enforces minGoldUnits when configured
    const withMinGold: BuyLimits = { ...LIMITS, minGoldUnits: 1_000_000_000n }; // 0.001 g
    expect(codeOf(() => quoteBuyByGrams({ ...base, limits: withMinGold, grams: '0.000999999999' }))).toBe('BELOW_MIN_GOLD');
    expect(messageOf(() => quoteBuyByGrams({ ...base, limits: withMinGold, grams: '0.000999999999' }))).toContain('Minimum purchase quantity is 0.001 grams');
    expect(codeOf(() => quoteBuyByGrams({ ...base, limits: withMinGold, grams: '0.001' }))).toBe('NO_ERROR');
  });

  it('rounds the value the customer pays UP', () => {
    // 0.000266667 g * 75000 = 20.000025 -> value must round UP to 20.01
    const q = quoteBuyByGrams({ grams: '0.000266667', pricePerGramUnits: PRICE_75K, feePpm: 0n, limits: LIMITS });
    expect(q.goldUnits * q.pricePerGramUnits <= q.goldValuePaisa * GOLD_PRICE_DIVISOR).toBe(true);
    expect((q.goldValuePaisa - 1n) * GOLD_PRICE_DIVISOR < q.goldUnits * q.pricePerGramUnits).toBe(true);
  });
});

describe('sell', () => {
  it('sells by grams with no fee', () => {
    const q = quoteSellByGrams({ grams: '2', pricePerGramUnits: PRICE_75K, feePpm: 0n });
    expect(presentSellQuote(q).payoutNpr).toBe('150000.00');
  });

  it('applies a sell-side fee once, rounded up', () => {
    const q = quoteSellByGrams({ grams: '1', pricePerGramUnits: PRICE_75K, feePpm: parseRatePercent('1') });
    const p = presentSellQuote(q);
    expect(p.grossValueNpr).toBe('75000.00');
    expect(p.platformFeeNpr).toBe('750.00');
    expect(p.payoutNpr).toBe('74250.00');
  });

  it('sell-by-money pays at least the requested amount, using the least gold', () => {
    const feePpm = parseRatePercent('1.5');
    const q = quoteSellByMoney({ payoutNpr: '1234.56', pricePerGramUnits: 243_488_321n, feePpm });
    expect(q.payoutPaisa >= 123_456n).toBe(true);
    const oneLess = quoteSellByGrams({
      grams: formatScaled(q.goldUnits - 1n, 12),
      pricePerGramUnits: 243_488_321n,
      feePpm,
    });
    expect(oneLess.payoutPaisa < 123_456n).toBe(true);
  });

  it('rejects dust', () => {
    expect(codeOf(() => quoteSellByGrams({ grams: '0.000000000001', pricePerGramUnits: PRICE_75K, feePpm: 0n }))).toBe(
      'GOLD_AMOUNT_TOO_SMALL',
    );
  });
});

describe('tola conversion', () => {
  it('1 tola = 11.6638038 g exactly', () => {
    expect(tolaUnitsToGoldUnits(10n ** 12n)).toBe(11_663_803_800_000n);
    expect(formatScaled(goldUnitsToTolaUnits(11_663_803_800_000n), 12)).toBe('1.000000000000');
  });

  it('converts a published per-tola rate to a per-gram price', () => {
    // NPR 2,84,000 per tola (demo figure) -> 24,348.8321 per gram (verified independently)
    const perGram = pricePerTolaToPricePerGram(28_400_000n);
    expect(perGram).toBe(243_488_321n);
    expect(pricePerGramToPricePerTola(perGram)).toBe(28_400_000n);
  });
});

describe('invariants over many pseudo-random cases', () => {
  // Deterministic LCG so failures are reproducible.
  let seed = 123456789n;
  const next = (mod: bigint): bigint => {
    seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
    return seed % mod;
  };

  it('buy-by-money: fee + gold value == total, gold never over-allocated, gold value within 1 unit', () => {
    for (let i = 0; i < 3000; i++) {
      const totalPaisa = 2_000n + next(99_998_001n);
      const price = 100_000_000n + next(4_000_000_000n); // NPR 10,000 - 410,000 per gram
      const feePpm = next(200_000n); // 0% - 20%
      const q = quoteBuyByMoney({
        amountNpr: formatScaled(totalPaisa, 2),
        pricePerGramUnits: price,
        feePpm,
        limits: { ...LIMITS, maxGoldUnits: 10n ** 20n },
      });
      expect(q.feePaisa + q.goldValuePaisa).toBe(q.totalPayablePaisa);
      expect(q.goldUnits * price <= q.goldValuePaisa * GOLD_PRICE_DIVISOR).toBe(true);
      expect((q.goldUnits + 1n) * price > q.goldValuePaisa * GOLD_PRICE_DIVISOR).toBe(true);
    }
  });

  it('buy-by-grams: customer always pays at least the gold value, fee is exact-or-up', () => {
    for (let i = 0; i < 3000; i++) {
      const goldUnits = 1_000_000_000n + next(5n * 10n ** 12n);
      const price = 100_000_000n + next(4_000_000_000n);
      const feePpm = next(200_000n);
      const q = quoteBuyByGrams({
        grams: formatScaled(goldUnits, 12),
        pricePerGramUnits: price,
        feePpm,
        limits: { minMoneyPaisa: 0n, maxMoneyPaisa: 10n ** 15n, maxGoldUnits: 10n ** 20n },
      });
      expect(q.goldValuePaisa * GOLD_PRICE_DIVISOR >= goldUnits * price).toBe(true);
      expect(q.feePaisa * 1_000_000n >= q.goldValuePaisa * feePpm).toBe(true);
      expect(q.totalPayablePaisa).toBe(q.goldValuePaisa + q.feePaisa);
    }
  });

  it('sell-by-money: payout >= target and minimal', () => {
    for (let i = 0; i < 2000; i++) {
      const target = 1n + next(50_000_000n);
      const price = 100_000_000n + next(4_000_000_000n);
      const feePpm = next(100_000n);
      const q = quoteSellByMoney({ payoutNpr: formatScaled(target, 2), pricePerGramUnits: price, feePpm });
      expect(q.payoutPaisa >= target).toBe(true);
      expect(q.grossValuePaisa - q.feePaisa).toBe(q.payoutPaisa);
    }
  });
});
