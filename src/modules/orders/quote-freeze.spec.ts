import { Test, TestingModule } from '@nestjs/testing';
import { BuyOrdersService } from './buy-orders.service';
import { QuotesService } from '../quotes/quotes.service';
import { PrismaService } from '../../prisma/prisma.service';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { SettingsService } from '../settings/settings.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';

describe('Quote and Order Freeze Invariant across Settings Changes', () => {
  let quotesService: QuotesService;
  let buyOrdersService: BuyOrdersService;
  let mockPrisma: any;
  let mockPricing: any;
  let mockSettings: any;
  let mockEligibility: any;

  beforeEach(async () => {
    mockPrisma = {
      goldQuote: {
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'quote-uuid-1',
          ...data,
        })),
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      buyOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'order-uuid-1',
          ...data,
          payment: {
            id: 'payment-uuid-1',
            provider: 'MOCK',
            providerRef: 'mock-ref-1',
            amountPaisa: data.totalPaisa,
            status: 'PENDING',
          },
        })),
      },
      $transaction: jest.fn(async (cb) => cb(mockPrisma)),
    };

    mockPricing = {
      getTradableRate: jest.fn().mockResolvedValue({
        id: 'rate-1',
        perGramUnits: 750000000n, // NPR 75,000 / g
        source: 'FENEGOSIDA_MANUAL',
      }),
    };

    mockSettings = {
      getInt: jest.fn().mockImplementation(async (key) => {
        if (key === 'pricing.quote_ttl_seconds') return 120;
        if (key === 'payments.window_minutes') return 15;
        return 0;
      }),
      isPurchaseModeEnabled: jest.fn().mockResolvedValue(true),
      getBuyFeePpm: jest.fn().mockResolvedValue(50000n), // 5% fee initially
      getBuyLimits: jest.fn().mockResolvedValue({
        minMoneyPaisa: 2000n,
        maxMoneyPaisa: 100000000n,
        minGoldUnits: 1000000000n,
        maxGoldUnits: 1000000000000000n,
      }),
    };

    mockEligibility = {
      assertCanTrade: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuotesService,
        BuyOrdersService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: GoldPricingService, useValue: mockPricing },
        { provide: SettingsService, useValue: mockSettings },
        { provide: TradeEligibilityService, useValue: mockEligibility },
      ],
    }).compile();

    quotesService = module.get<QuotesService>(QuotesService);
    buyOrdersService = module.get<BuyOrdersService>(BuyOrdersService);
  });

  it('preserves frozen quote and order amounts even after subsequent settings changes', async () => {
    // 1. Create a quote for NPR 100 under 5% fee policy
    const quoteResult = await quotesService.createBuyQuote('user-1', { mode: 'MONEY', amount: '100' });
    expect(quoteResult.totalPayableNpr).toBe('100.00');
    expect(quoteResult.platformFeeNpr).toBe('5.00');
    expect(quoteResult.goldValueNpr).toBe('95.00');

    const storedQuoteInDb = {
      id: quoteResult.quoteId,
      userId: 'user-1',
      side: 'BUY',
      mode: 'MONEY',
      rateId: 'rate-1',
      pricePerGramUnits: 750000000n,
      feePpm: 50000n,
      goldUnits: 1266666666n,
      grossPaisa: 9500n,
      feePaisa: 500n,
      totalPaisa: 10000n,
      expiresAt: quoteResult.expiresAt,
      usedAt: null,
    };
    mockPrisma.goldQuote.findUnique.mockResolvedValue(storedQuoteInDb);

    // 2. Admin subsequently changes settings (e.g. fee changed to 10%, or mode disabled)
    mockSettings.getBuyFeePpm.mockResolvedValue(100000n); // 10%
    mockSettings.isPurchaseModeEnabled.mockResolvedValue(false); // Mode A disabled!

    // 3. User places order using previously generated valid quote
    const orderResult = await buyOrdersService.place('user-1', storedQuoteInDb.id, 'idempotency-key-1');

    // 4. Assert order honors original frozen quote, NOT the new settings
    expect(orderResult.totalPayableNpr).toBe('100.00');
    expect(orderResult.platformFeeNpr).toBe('5.00');
    expect(orderResult.goldValueNpr).toBe('95.00');
    expect(orderResult.payment?.status).toBe('PENDING');

    expect(mockPrisma.buyOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalPaisa: 10000n,
          feePaisa: 500n,
          goldValuePaisa: 9500n,
        }),
      }),
    );
  });
});
