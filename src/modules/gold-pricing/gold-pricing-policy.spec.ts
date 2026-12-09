import { Test, TestingModule } from '@nestjs/testing';
import { GoldPricingController } from './gold-pricing.controller';
import { GoldPricingService } from './gold-pricing.service';
import { SettingsService } from '../settings/settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

describe('GoldPricingController & GoldPricingService - Public Purchase Policy', () => {
  let controller: GoldPricingController;
  let pricingService: GoldPricingService;
  let mockSettings: any;
  let mockPrisma: any;
  let mockAudit: any;

  beforeEach(async () => {
    mockSettings = {
      isPurchaseModeEnabled: jest.fn().mockImplementation(async (mode: string) => true),
      getBuyFeePpm: jest.fn().mockImplementation(async (mode: string) => {
        return mode === 'MONEY' ? 50000n : 50000n; // 5%
      }),
      getBuyLimits: jest.fn().mockResolvedValue({
        minMoneyPaisa: 2000n,
        maxMoneyPaisa: 100000000n,
        minGoldUnits: 1000000000n, // 0.001 g
        maxGoldUnits: 1000000000000000n, // 1000 g
      }),
      getBool: jest.fn().mockImplementation(async (key: string) => {
        if (key === 'trading.paused') return false;
        return false;
      }),
    };

    mockPrisma = {
      goldRate: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };

    mockAudit = {
      log: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [GoldPricingController],
      providers: [
        GoldPricingService,
        { provide: SettingsService, useValue: mockSettings },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: mockAudit },
      ],
    }).compile();

    controller = module.get<GoldPricingController>(GoldPricingController);
    pricingService = module.get<GoldPricingService>(GoldPricingService);
  });

  it('exposes public purchase policy metadata with exact BigInt formatted percentages and limits', async () => {
    const res = await controller.purchasePolicy();
    expect(res).toBeDefined();
    expect(res.tradingPaused).toBe(false);

    // Fixed amount
    expect(res.fixedAmount.enabled).toBe(true);
    expect(res.fixedAmount.feePercent).toBe('5');
    expect(res.fixedAmount.minAmountNpr).toBe('20.00');
    expect(res.fixedAmount.maxAmountNpr).toBe('1000000.00');
    expect(res.fixedAmount.maxGoldGrams).toBe('1000.000000000000');

    // Fixed quantity
    expect(res.fixedQuantity.enabled).toBe(true);
    expect(res.fixedQuantity.feePercent).toBe('5');
    expect(res.fixedQuantity.minGoldGrams).toBe('0.001000000000');
    expect(res.fixedQuantity.maxGoldGrams).toBe('1000.000000000000');
    expect(res.fixedQuantity.minPayableNpr).toBe('20.00');
    expect(res.fixedQuantity.maxPayableNpr).toBe('1000000.00');

    // No internal secrets
    expect((res as any).secret).toBeUndefined();
    expect((res as any).database).toBeUndefined();
  });

  it('disables both modes when trading is paused', async () => {
    mockSettings.getBool.mockImplementation(async (key: string) => {
      if (key === 'trading.paused') return true;
      return false;
    });

    const res = await controller.purchasePolicy();
    expect(res.tradingPaused).toBe(true);
    expect(res.fixedAmount.enabled).toBe(false);
    expect(res.fixedQuantity.enabled).toBe(false);
  });

  it('disables individual modes when their specific switch is false', async () => {
    mockSettings.isPurchaseModeEnabled.mockImplementation(async (mode: string) => {
      return mode === 'GRAMS'; // MONEY disabled, GRAMS enabled
    });

    const res = await controller.purchasePolicy();
    expect(res.tradingPaused).toBe(false);
    expect(res.fixedAmount.enabled).toBe(false);
    expect(res.fixedQuantity.enabled).toBe(true);
  });

  it('fails safely and throws error if reading settings fails', async () => {
    mockSettings.getBuyLimits.mockRejectedValue(new Error('Settings connection timeout'));

    await expect(controller.purchasePolicy()).rejects.toThrow('Settings connection timeout');
  });

  it('reflects customized legacy fallback fee in public purchase policy response', async () => {
    mockSettings.getBuyFeePpm.mockImplementation(async (mode: string) => {
      return 35000n; // 3.5% effective legacy fee for both
    });

    const res = await controller.purchasePolicy();
    expect(res.fixedAmount.feePercent).toBe('3.5');
    expect(res.fixedQuantity.feePercent).toBe('3.5');
  });
});
