import { DomainError } from '../../common/money';
import { BuyOrdersService } from './buy-orders.service';
import { SellOrdersService } from './sell-orders.service';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { SettingsService } from '../settings/settings.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';
import { LedgerService } from '../ledger/ledger.service';

describe('Orders Services - Emergency Pause (FIN-02)', () => {
  let buyOrdersService: BuyOrdersService;
  let sellOrdersService: SellOrdersService;
  let mockPrisma: any;
  let mockPricing: any;
  let mockSettings: any;
  let mockEligibility: any;
  let mockLedger: any;

  beforeEach(() => {
    mockPrisma = {
      $transaction: jest.fn(),
      buyOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      sellOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      goldQuote: {
        findUnique: jest.fn(),
        updateMany: jest.fn(),
      },
    };

    mockEligibility = {
      assertCanTrade: jest.fn().mockResolvedValue(undefined),
    };

    mockSettings = {
      getInt: jest.fn().mockResolvedValue(15),
    };

    mockPricing = {
      getTradableRate: jest.fn(),
    };

    mockLedger = {
      postSell: jest.fn(),
    };

    buyOrdersService = new BuyOrdersService(
      mockPrisma,
      mockPricing as unknown as GoldPricingService,
      mockSettings as unknown as SettingsService,
      mockEligibility as unknown as TradeEligibilityService,
    );

    sellOrdersService = new SellOrdersService(
      mockPrisma,
      mockLedger as unknown as LedgerService,
      mockPricing as unknown as GoldPricingService,
      mockEligibility as unknown as TradeEligibilityService,
    );
  });

  describe('BuyOrdersService.place', () => {
    it('rejects buy order placement when trading is paused', async () => {
      mockPricing.getTradableRate.mockRejectedValue(
        new DomainError('TRADING_UNAVAILABLE', 'Trading is temporarily paused.'),
      );

      await expect(
        buyOrdersService.place('user-1', 'quote-1', 'idempotency-key-12345'),
      ).rejects.toThrow('Trading is temporarily paused.');

      // Asserts that no database transaction, order, or payment was created
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.buyOrder.create).not.toHaveBeenCalled();
    });

    it('fails safely and does not create orders if rate/settings read fails', async () => {
      mockPricing.getTradableRate.mockRejectedValue(new Error('DB read timeout'));

      await expect(
        buyOrdersService.place('user-1', 'quote-1', 'idempotency-key-12345'),
      ).rejects.toThrow('DB read timeout');

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('proceeds with order placement when trading is unpaused', async () => {
      mockPricing.getTradableRate.mockResolvedValue({ id: 'rate-1' });
      mockPrisma.$transaction.mockImplementation(async () => ({
        id: 'order-1',
        status: 'PENDING_PAYMENT',
        goldUnits: 1000000000000n,
        pricePerGramUnits: 750000000n,
        goldValuePaisa: 100000n,
        feePaisa: 5000n,
        totalPaisa: 105000n,
        expiresAt: new Date(),
        completedAt: null,
        payment: null,
      }));

      const result = await buyOrdersService.place('user-1', 'quote-1', 'idempotency-key-12345');
      expect(result.orderId).toBe('order-1');
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('SellOrdersService.place', () => {
    it('rejects sell order placement when trading is paused', async () => {
      mockPricing.getTradableRate.mockRejectedValue(
        new DomainError('TRADING_UNAVAILABLE', 'Trading is temporarily paused.'),
      );

      await expect(
        sellOrdersService.place('user-1', 'quote-1', 'bank-1', 'idempotency-key-67890'),
      ).rejects.toThrow('Trading is temporarily paused.');

      // Asserts that no transaction, wallet lock, sell order, or ledger post occurred
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.sellOrder.create).not.toHaveBeenCalled();
      expect(mockLedger.postSell).not.toHaveBeenCalled();
    });

    it('fails safely and does not create sell orders if rate/settings read fails', async () => {
      mockPricing.getTradableRate.mockRejectedValue(new Error('Database unavailable'));

      await expect(
        sellOrdersService.place('user-1', 'quote-1', 'bank-1', 'idempotency-key-67890'),
      ).rejects.toThrow('Database unavailable');

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('proceeds with sell order placement when trading is unpaused', async () => {
      mockPricing.getTradableRate.mockResolvedValue({ id: 'rate-1' });
      mockPrisma.$transaction.mockImplementation(async () => ({
        id: 'sell-1',
        status: 'COMPLETED',
        goldUnits: 1000000000000n,
        pricePerGramUnits: 750000000n,
        grossPaisa: 100000n,
        feePaisa: 0n,
        payoutPaisa: 100000n,
        createdAt: new Date(),
        withdrawal: null,
      }));

      const result = await sellOrdersService.place('user-1', 'quote-1', 'bank-1', 'idempotency-key-67890');
      expect(result.orderId).toBe('sell-1');
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    });
  });
});
