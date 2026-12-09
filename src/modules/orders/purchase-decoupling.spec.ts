import { Test, TestingModule } from '@nestjs/testing';
import { BuyOrdersService } from './buy-orders.service';
import { QuotesService } from '../quotes/quotes.service';
import { PrismaService } from '../../prisma/prisma.service';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { SettingsService } from '../settings/settings.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';

describe('Purchase Decoupling from Physical Inventory (BACKEND-05 Regression Test)', () => {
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
          id: 'quote-uuid-large',
          ...data,
        })),
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      buyOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'order-uuid-large',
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
      // In the database, physical gold inventory is only 20g, but customer has purchased 50g
      physicalGoldInventoryMovement: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { goldUnits: 20_000_000_000_000n } }), // 20g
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
      getBuyFeePpm: jest.fn().mockResolvedValue(50000n), // 5% fee
      getBuyLimits: jest.fn().mockResolvedValue({
        minMoneyPaisa: 2000n,
        maxMoneyPaisa: 1000000000n, // High cap
        minGoldUnits: 1000000000n,
        maxGoldUnits: 1000000000000000n, // 1000g cap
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

  it('accepts and places a purchase of 50g gold when physical inventory is only 20g (unbacked shortfall tolerated)', async () => {
    // 1. Customer requests a quote for 50g gold (which exceeds the 20g physical vault balance)
    const quote = await quotesService.createBuyQuote('user-1', { mode: 'GRAMS', amount: '50' });
    expect(quote.goldGrams).toBe('50.000000000000');

    mockPrisma.goldQuote.findUnique.mockResolvedValue({
      id: quote.quoteId,
      userId: 'user-1',
      side: 'BUY',
      mode: 'GRAMS',
      rateId: 'rate-1',
      pricePerGramUnits: 750000000n,
      feePpm: 50000n,
      goldUnits: 50_000_000_000_000n, // 50g
      grossPaisa: 375000000n,
      feePaisa: 18750000n,
      totalPaisa: 393750000n,
      expiresAt: quote.expiresAt,
      usedAt: null,
    });

    // 2. Placing the order MUST succeed without being rejected due to physical inventory shortfall
    const order = await buyOrdersService.place('user-1', quote.quoteId, 'idempotency-key-50g');

    expect(order.orderId).toBe('order-uuid-large');
    expect(order.goldGrams).toBe('50.000000000000');
    expect(order.status).toBe('PENDING_PAYMENT');
    expect(mockPrisma.buyOrder.create).toHaveBeenCalledTimes(1);
  });
});
