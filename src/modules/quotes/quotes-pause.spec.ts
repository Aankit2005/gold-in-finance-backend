import { DomainError } from '../../common/money';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { QuotesService } from './quotes.service';
import { SettingsService } from '../settings/settings.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';

describe('QuotesService - Emergency Pause (FIN-02)', () => {
  let quotesService: QuotesService;
  let mockPrisma: any;
  let mockPricing: any;
  let mockSettings: any;
  let mockEligibility: any;

  beforeEach(() => {
    mockPrisma = {
      goldQuote: {
        create: jest.fn(),
      },
    };

    mockEligibility = {
      assertCanTrade: jest.fn().mockResolvedValue(undefined),
    };

    mockSettings = {
      getInt: jest.fn().mockImplementation(async (key: string) => {
        if (key === 'pricing.quote_ttl_seconds') return 120;
        return 0;
      }),
      getBuyLimits: jest.fn().mockResolvedValue({
        minMoneyPaisa: 2000n,
        maxMoneyPaisa: 100000000n,
        minGoldUnits: 1000000000n,
        maxGoldUnits: 1000000000000000n,
      }),
      getFeePpm: jest.fn().mockResolvedValue(50000n),
      getBuyFeePpm: jest.fn().mockResolvedValue(50000n),
      isPurchaseModeEnabled: jest.fn().mockResolvedValue(true),
    };

    mockPricing = {
      getTradableRate: jest.fn(),
    };

    quotesService = new QuotesService(
      mockPrisma,
      mockPricing as unknown as GoldPricingService,
      mockSettings as unknown as SettingsService,
      mockEligibility as unknown as TradeEligibilityService,
    );
  });

  it('rejects new buy quotes when trading is paused', async () => {
    mockPricing.getTradableRate.mockRejectedValue(
      new DomainError('TRADING_UNAVAILABLE', 'Trading is temporarily paused.'),
    );

    await expect(
      quotesService.createBuyQuote('user-1', { mode: 'MONEY', amount: '1000' }),
    ).rejects.toThrow('Trading is temporarily paused.');

    expect(mockPrisma.goldQuote.create).not.toHaveBeenCalled();
  });

  it('rejects new sell quotes when trading is paused', async () => {
    mockPricing.getTradableRate.mockRejectedValue(
      new DomainError('TRADING_UNAVAILABLE', 'Trading is temporarily paused.'),
    );

    await expect(
      quotesService.createSellQuote('user-1', { mode: 'GRAMS', amount: '10' }),
    ).rejects.toThrow('Trading is temporarily paused.');

    expect(mockPrisma.goldQuote.create).not.toHaveBeenCalled();
  });

  it('permits quote generation when trading is not paused', async () => {
    const validRate = {
      id: 'rate-1',
      perGramUnits: 750000000n,
      source: 'FENEGOSIDA_MANUAL',
    };
    mockPricing.getTradableRate.mockResolvedValue(validRate);
    mockPrisma.goldQuote.create.mockResolvedValue({
      id: 'quote-1',
    });

    const quote = await quotesService.createBuyQuote('user-1', { mode: 'MONEY', amount: '1000' });
    expect(quote.quoteId).toBe('quote-1');
    expect(mockPrisma.goldQuote.create).toHaveBeenCalledTimes(1);
  });

  it('fails safely and rejects quote generation if settings or rate read fails', async () => {
    mockPricing.getTradableRate.mockRejectedValue(new Error('Database connection failed'));

    await expect(
      quotesService.createBuyQuote('user-1', { mode: 'MONEY', amount: '1000' }),
    ).rejects.toThrow('Database connection failed');

    expect(mockPrisma.goldQuote.create).not.toHaveBeenCalled();
  });

  it('rejects buy quotes for Mode A (MONEY) when purchase.fixed_amount.enabled is false', async () => {
    mockSettings.isPurchaseModeEnabled.mockImplementation(async (mode: string) => mode !== 'MONEY');
    const validRate = { id: 'rate-1', perGramUnits: 750000000n, source: 'FENEGOSIDA_MANUAL' };
    mockPricing.getTradableRate.mockResolvedValue(validRate);

    await expect(
      quotesService.createBuyQuote('user-1', { mode: 'MONEY', amount: '1000' }),
    ).rejects.toThrow('Fixed-amount gold purchases are temporarily disabled.');

    expect(mockPrisma.goldQuote.create).not.toHaveBeenCalled();
  });

  it('rejects buy quotes for Mode B (GRAMS) when purchase.fixed_quantity.enabled is false', async () => {
    mockSettings.isPurchaseModeEnabled.mockImplementation(async (mode: string) => mode !== 'GRAMS');
    const validRate = { id: 'rate-1', perGramUnits: 750000000n, source: 'FENEGOSIDA_MANUAL' };
    mockPricing.getTradableRate.mockResolvedValue(validRate);

    await expect(
      quotesService.createBuyQuote('user-1', { mode: 'GRAMS', amount: '10' }),
    ).rejects.toThrow('Fixed-quantity gold purchases are temporarily disabled.');

    expect(mockPrisma.goldQuote.create).not.toHaveBeenCalled();
  });

  it('applies independent mode-specific fees for Mode A and Mode B', async () => {
    mockSettings.isPurchaseModeEnabled.mockResolvedValue(true);
    mockSettings.getBuyFeePpm.mockImplementation(async (mode: string) => {
      return mode === 'MONEY' ? 30000n : 50000n; // 3% for Mode A, 5% for Mode B
    });
    const validRate = { id: 'rate-1', perGramUnits: 750000000n, source: 'FENEGOSIDA_MANUAL' };
    mockPricing.getTradableRate.mockResolvedValue(validRate);
    mockPrisma.goldQuote.create.mockImplementation(async ({ data }: any) => ({ id: 'quote-created', ...data }));

    const quoteA = await quotesService.createBuyQuote('user-1', { mode: 'MONEY', amount: '1000' });
    expect(quoteA.platformFeeNpr).toBe('30.00'); // 3% of 1000 = 30

    const quoteB = await quotesService.createBuyQuote('user-1', { mode: 'GRAMS', amount: '1' });
    expect(quoteB.platformFeeNpr).toBe('3750.00'); // 5% of 75000 = 3750
  });

  describe('Tola Unit Support in QuotesService', () => {
    beforeEach(() => {
      mockSettings.isPurchaseModeEnabled.mockResolvedValue(true);
      mockSettings.getBuyFeePpm.mockResolvedValue(50000n);
      const validRate = { id: 'rate-1', perGramUnits: 750000000n, source: 'FENEGOSIDA_MANUAL' };
      mockPricing.getTradableRate.mockResolvedValue(validRate);
      mockPrisma.goldQuote.create.mockImplementation(async ({ data }: any) => ({ id: 'quote-created', ...data }));
    });

    it('rejects TOLA unit when mode is MONEY', async () => {
      await expect(
        quotesService.createBuyQuote('user-1', { mode: 'MONEY', amount: '100', unit: 'TOLA' }),
      ).rejects.toThrow('unit is not allowed when mode is MONEY.');
    });

    it('defaults omitted unit to GRAMS for mode GRAMS', async () => {
      const q = await quotesService.createBuyQuote('user-1', { mode: 'GRAMS', amount: '1' });
      expect(q.goldGrams).toBe('1.000000000000');
    });

    it('converts 1 TOLA to exactly 11.663803800000 grams', async () => {
      const q = await quotesService.createBuyQuote('user-1', { mode: 'GRAMS', amount: '1', unit: 'TOLA' });
      expect(q.goldGrams).toBe('11.663803800000');
      expect(q.goldTola).toBe('1.000000000000');
    });

    it('converts fractional tola with exact integer precision and rounds down in customer asset allocation', async () => {
      // 0.5 Tola = 5.831901900000 grams
      const q = await quotesService.createBuyQuote('user-1', { mode: 'GRAMS', amount: '0.5', unit: 'TOLA' });
      expect(q.goldGrams).toBe('5.831901900000');
      expect(q.goldTola).toBe('0.500000000000');
    });

    it('enforces limits on converted gold units and payable amounts for TOLA purchases', async () => {
      // Very small tola: 0.00001 tola = 0.000116638038 g -> below min gold 0.001g (1_000_000_000n units)
      await expect(
        quotesService.createBuyQuote('user-1', { mode: 'GRAMS', amount: '0.00001', unit: 'TOLA' }),
      ).rejects.toThrow('Minimum purchase quantity is 0.001 grams');

      // Huge tola: 100 tola = 1166.38038 g -> above max 1000g
      await expect(
        quotesService.createBuyQuote('user-1', { mode: 'GRAMS', amount: '100', unit: 'TOLA' }),
      ).rejects.toThrow('Maximum purchase quantity is 1000 grams');
    });
  });

  describe('Sell Quote Unit Handling', () => {
    beforeEach(() => {
      const validRate = { id: 'rate-1', perGramUnits: 750000000n, source: 'FENEGOSIDA_MANUAL' };
      mockPricing.getTradableRate.mockResolvedValue(validRate);
      mockSettings.getFeePpm.mockResolvedValue(0n);
      // Mock sufficient wallet balance: 100g = 100_000_000_000_000n units
      mockPrisma.goldWallet = {
        findUnique: jest.fn().mockResolvedValue({ userId: 'user-1', availableUnits: 100_000_000_000_000n }),
      };
      mockPrisma.goldQuote.create.mockImplementation(async ({ data }: any) => ({ id: 'quote-created', ...data }));
    });

    it('SELL GRAMS without unit succeeds and interprets amount as grams', async () => {
      const q = await quotesService.createSellQuote('user-1', { mode: 'GRAMS', amount: '2' });
      expect(q.goldGrams).toBe('2.000000000000');
      expect(mockPrisma.goldQuote.create).toHaveBeenCalledTimes(1);
    });

    it('SELL GRAMS with unit GRAMS succeeds and interprets amount as grams', async () => {
      const q = await quotesService.createSellQuote('user-1', { mode: 'GRAMS', amount: '2', unit: 'GRAMS' });
      expect(q.goldGrams).toBe('2.000000000000');
      expect(mockPrisma.goldQuote.create).toHaveBeenCalledTimes(1);
    });

    it('SELL GRAMS with unit TOLA is rejected before quote persistence', async () => {
      await expect(
        quotesService.createSellQuote('user-1', { mode: 'GRAMS', amount: '1', unit: 'TOLA' }),
      ).rejects.toThrow('TOLA unit is not supported for gold sales. Please specify quantity in GRAMS.');

      expect(mockPrisma.goldQuote.create).not.toHaveBeenCalled();
    });

    it('SELL MONEY with any supplied unit is rejected before quote persistence', async () => {
      await expect(
        quotesService.createSellQuote('user-1', { mode: 'MONEY', amount: '1000', unit: 'GRAMS' }),
      ).rejects.toThrow('unit is not allowed when mode is MONEY.');

      await expect(
        quotesService.createSellQuote('user-1', { mode: 'MONEY', amount: '1000', unit: 'TOLA' }),
      ).rejects.toThrow('unit is not allowed when mode is MONEY.');

      expect(mockPrisma.goldQuote.create).not.toHaveBeenCalled();
    });
  });
});
