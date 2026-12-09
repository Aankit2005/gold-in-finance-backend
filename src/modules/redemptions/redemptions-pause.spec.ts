import { DomainError } from '../../common/money';
import { RedemptionsService } from './redemptions.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LedgerService } from '../ledger/ledger.service';
import { SettingsService } from '../settings/settings.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';
import { AuditService } from '../audit/audit.service';

describe('RedemptionsService - Emergency Pause & Coupling (FIN-02)', () => {
  let redemptionsService: RedemptionsService;
  let mockPrisma: any;
  let mockLedger: any;
  let mockSettings: any;
  let mockEligibility: any;
  let mockAudit: any;

  beforeEach(() => {
    mockPrisma = {
      $transaction: jest.fn(),
      physicalGoldRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      goldWallet: {
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
      },
      user: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'user-1', phone: '+9779812345678' }),
      },
    };

    mockEligibility = {
      assertCanTrade: jest.fn().mockResolvedValue(undefined),
    };

    mockSettings = {
      getBool: jest.fn(),
      get: jest.fn().mockImplementation(async (key: string) => {
        if (key === 'redemption.min_grams') return '5';
        return '';
      }),
    };

    mockLedger = {
      postRedemption: jest.fn(),
    };

    mockAudit = {
      log: jest.fn(),
    };

    redemptionsService = new RedemptionsService(
      mockPrisma as unknown as PrismaService,
      mockLedger as unknown as LedgerService,
      mockSettings as unknown as SettingsService,
      mockEligibility as unknown as TradeEligibilityService,
      mockAudit as unknown as AuditService,
    );
  });

  it('rejects redemption requests when global trading.paused is true', async () => {
    mockSettings.getBool.mockImplementation(async (key: string) => {
      if (key === 'redemption.enabled') return true;
      if (key === 'trading.paused') return true;
      return false;
    });

    await expect(
      redemptionsService.request('user-1', { grams: '10', method: 'PICKUP', location: 'Kathmandu' }, 'idem-1'),
    ).rejects.toThrow('Physical gold requests are not available right now.');

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.goldWallet.update).not.toHaveBeenCalled();
    expect(mockPrisma.physicalGoldRequest.create).not.toHaveBeenCalled();
  });

  it('reports enabled: false in config when global trading.paused is true', async () => {
    mockSettings.getBool.mockImplementation(async (key: string) => {
      if (key === 'redemption.enabled') return true;
      if (key === 'trading.paused') return true;
      return false;
    });

    const config = await redemptionsService.config();
    expect(config.enabled).toBe(false);
  });

  it('rejects redemption requests when redemption.enabled is false (even if trading is not paused)', async () => {
    mockSettings.getBool.mockImplementation(async (key: string) => {
      if (key === 'redemption.enabled') return false;
      if (key === 'trading.paused') return false;
      return false;
    });

    await expect(
      redemptionsService.request('user-1', { grams: '10', method: 'PICKUP', location: 'Kathmandu' }, 'idem-2'),
    ).rejects.toThrow('Physical gold requests are not available right now.');

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('permits redemption requests when redemption.enabled is true and trading is unpaused', async () => {
    mockSettings.getBool.mockImplementation(async (key: string) => {
      if (key === 'redemption.enabled') return true;
      if (key === 'trading.paused') return false;
      return false;
    });

    mockPrisma.$transaction.mockImplementation(async (callback: any) => {
      return { id: 'req-1', status: 'PENDING', goldUnits: 10000000000000n, method: 'PICKUP', location: 'Kathmandu' };
    });

    const result = await redemptionsService.request('user-1', { grams: '10', method: 'PICKUP', location: 'Kathmandu' }, 'idem-3');
    expect(result.id).toBe('req-1');
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('fails safely and rejects request if settings read throws', async () => {
    mockSettings.getBool.mockRejectedValue(new Error('Database timeout'));

    await expect(
      redemptionsService.request('user-1', { grams: '10', method: 'PICKUP', location: 'Kathmandu' }, 'idem-4'),
    ).rejects.toThrow('Database timeout');

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});
