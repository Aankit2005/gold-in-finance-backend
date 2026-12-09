import { Test, TestingModule } from '@nestjs/testing';
import { SettingsService } from './settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import { DomainError } from '../../common/money';

describe('SettingsService - Dual Purchase Mode Policies', () => {
  let settingsService: SettingsService;
  let mockPrisma: any;

  beforeEach(async () => {
    mockPrisma = {
      systemSetting: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        upsert: jest.fn().mockImplementation(async ({ where, update, create }) => ({
          key: where.key,
          value: update?.value ?? create?.value,
        })),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SettingsService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    settingsService = module.get<SettingsService>(SettingsService);
  });

  describe('Legacy Fee Compatibility', () => {
    it('uses legacy fee.buy_percent when mode-specific fee is not persisted in database', async () => {
      // mode-specific keys return null; legacy key returns 4%
      mockPrisma.systemSetting.findUnique.mockImplementation(async ({ where }: any) => {
        if (where.key === 'fee.buy_percent') return { key: 'fee.buy_percent', value: '4' };
        return null;
      });

      const feeMoney = await settingsService.getBuyFeePpm('MONEY');
      const feeGrams = await settingsService.getBuyFeePpm('GRAMS');

      expect(feeMoney).toBe(40000n); // 4%
      expect(feeGrams).toBe(40000n); // 4%
    });

    it('prefers explicitly persisted mode-specific fee over legacy fee.buy_percent', async () => {
      mockPrisma.systemSetting.findUnique.mockImplementation(async ({ where }: any) => {
        if (where.key === 'fee.buy_fixed_amount_percent') return { key: 'fee.buy_fixed_amount_percent', value: '2.5' };
        if (where.key === 'fee.buy_fixed_quantity_percent') return { key: 'fee.buy_fixed_quantity_percent', value: '3.5' };
        if (where.key === 'fee.buy_percent') return { key: 'fee.buy_percent', value: '5' };
        return null;
      });

      const feeMoney = await settingsService.getBuyFeePpm('MONEY');
      const feeGrams = await settingsService.getBuyFeePpm('GRAMS');

      expect(feeMoney).toBe(25000n); // 2.5%
      expect(feeGrams).toBe(35000n); // 3.5%
    });

    it('getAll() reflects effective legacy fee for mode-specific fees when mode fees are not persisted', async () => {
      mockPrisma.systemSetting.findMany.mockResolvedValue([
        { key: 'fee.buy_percent', value: '4' },
      ]);

      const all = await settingsService.getAll();
      expect(all['fee.buy_percent']).toBe('4');
      expect(all['fee.buy_fixed_amount_percent']).toBe('4');
      expect(all['fee.buy_fixed_quantity_percent']).toBe('4');

      // Does not mutate database on read
      expect(mockPrisma.systemSetting.upsert).not.toHaveBeenCalled();
    });

    it('getAll() displays explicit mode fees when persisted, without overwriting each other', async () => {
      mockPrisma.systemSetting.findMany.mockResolvedValue([
        { key: 'fee.buy_percent', value: '4' },
        { key: 'fee.buy_fixed_amount_percent', value: '2.5' },
      ]);

      const all = await settingsService.getAll();
      expect(all['fee.buy_percent']).toBe('4');
      expect(all['fee.buy_fixed_amount_percent']).toBe('2.5');
      // fixed quantity falls back to custom legacy 4%
      expect(all['fee.buy_fixed_quantity_percent']).toBe('4');
    });

    it('get() reflects effective legacy fee for individual keys when not persisted', async () => {
      mockPrisma.systemSetting.findUnique.mockImplementation(async ({ where }: any) => {
        if (where.key === 'fee.buy_percent') return { key: 'fee.buy_percent', value: '3.75' };
        return null;
      });

      expect(await settingsService.get('fee.buy_fixed_amount_percent')).toBe('3.75');
      expect(await settingsService.get('fee.buy_fixed_quantity_percent')).toBe('3.75');
      // Does not mutate database on read
      expect(mockPrisma.systemSetting.upsert).not.toHaveBeenCalled();
    });
  });

  describe('Purchase Mode Enablement', () => {
    it('returns true by default when setting is not in database', async () => {
      mockPrisma.systemSetting.findUnique.mockResolvedValue(null);

      expect(await settingsService.isPurchaseModeEnabled('MONEY')).toBe(true);
      expect(await settingsService.isPurchaseModeEnabled('GRAMS')).toBe(true);
    });

    it('returns false when specific mode is disabled in database', async () => {
      mockPrisma.systemSetting.findUnique.mockImplementation(async ({ where }: any) => {
        if (where.key === 'purchase.fixed_amount.enabled') return { key: 'purchase.fixed_amount.enabled', value: 'false' };
        if (where.key === 'purchase.fixed_quantity.enabled') return { key: 'purchase.fixed_quantity.enabled', value: 'true' };
        return null;
      });

      expect(await settingsService.isPurchaseModeEnabled('MONEY')).toBe(false);
      expect(await settingsService.isPurchaseModeEnabled('GRAMS')).toBe(true);
    });
  });

  describe('Limits Validation and Boundary Checks', () => {
    it('rejects setting minimum money greater than maximum money', async () => {
      mockPrisma.systemSetting.findUnique.mockImplementation(async ({ where }: any) => {
        if (where.key === 'limits.max_money_npr') return { key: 'limits.max_money_npr', value: '1000' };
        return null;
      });

      await expect(
        settingsService.set('limits.min_money_npr', '2000', 'admin-1'),
      ).rejects.toThrow('Minimum purchase amount cannot exceed maximum purchase amount.');
    });

    it('rejects setting maximum money less than minimum money', async () => {
      mockPrisma.systemSetting.findUnique.mockImplementation(async ({ where }: any) => {
        if (where.key === 'limits.min_money_npr') return { key: 'limits.min_money_npr', value: '500' };
        return null;
      });

      await expect(
        settingsService.set('limits.max_money_npr', '200', 'admin-1'),
      ).rejects.toThrow('Minimum purchase amount cannot exceed maximum purchase amount.');
    });

    it('rejects setting minimum gold grams greater than maximum gold grams', async () => {
      mockPrisma.systemSetting.findUnique.mockImplementation(async ({ where }: any) => {
        if (where.key === 'limits.max_gold_grams') return { key: 'limits.max_gold_grams', value: '10' };
        return null;
      });

      await expect(
        settingsService.set('limits.min_gold_grams', '20', 'admin-1'),
      ).rejects.toThrow('Minimum gold quantity cannot exceed maximum gold quantity.');
    });

    it('rejects invalid percentage values (>= 100 or non-numeric)', async () => {
      await expect(
        settingsService.set('fee.buy_fixed_amount_percent', '100', 'admin-1'),
      ).rejects.toThrow('Fee rate must be below 100%.');

      await expect(
        settingsService.set('fee.buy_fixed_amount_percent', '-5', 'admin-1'),
      ).rejects.toThrow();
    });

    it('allows valid limit updates when relationship holds', async () => {
      mockPrisma.systemSetting.findUnique.mockImplementation(async ({ where }: any) => {
        if (where.key === 'limits.max_money_npr') return { key: 'limits.max_money_npr', value: '1000000' };
        return null;
      });

      const updated = await settingsService.set('limits.min_money_npr', '50', 'admin-1');
      expect(updated).toBe('50');
    });
  });
});
