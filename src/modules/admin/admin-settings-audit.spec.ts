import { BadRequestException } from '@nestjs/common';
import { AdminService } from './admin.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LedgerService } from '../ledger/ledger.service';
import { SettingsService } from '../settings/settings.service';
import { AuditService } from '../audit/audit.service';

describe('AdminService.updateSetting - Audit Atomicity & Reason (FIN-02)', () => {
  let adminService: AdminService;
  let settingsService: SettingsService;
  let auditService: AuditService;
  let mockPrisma: any;
  let mockLedger: any;
  let mockTxClient: {
    systemSetting: {
      findUnique: jest.Mock;
      upsert: jest.Mock;
    };
    auditLog: {
      create: jest.Mock;
    };
  };
  let transactionCommitted: boolean;
  let transactionRolledBack: boolean;

  beforeEach(() => {
    transactionCommitted = false;
    transactionRolledBack = false;

    mockTxClient = {
      systemSetting: {
        findUnique: jest.fn().mockResolvedValue({ key: 'trading.paused', value: 'false' }),
        upsert: jest.fn().mockImplementation(async ({ create, update }) => ({
          key: 'trading.paused',
          value: create?.value ?? update?.value,
        })),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-log-uuid-1' }),
      },
    };

    mockPrisma = {
      $transaction: jest.fn(async (callback: (tx: any) => Promise<any>) => {
        try {
          const result = await callback(mockTxClient);
          transactionCommitted = true;
          return result;
        } catch (err) {
          transactionRolledBack = true;
          transactionCommitted = false;
          throw err;
        }
      }),
      systemSetting: {
        findMany: jest.fn().mockResolvedValue([
          { key: 'trading.paused', value: 'false' },
          { key: 'fee.buy_percent', value: '5' },
        ]),
        findUnique: jest.fn().mockImplementation(async ({ where }) => {
          if (where.key === 'trading.paused') return { key: 'trading.paused', value: 'false' };
          if (where.key === 'fee.buy_percent') return { key: 'fee.buy_percent', value: '5' };
          return null;
        }),
        upsert: jest.fn().mockImplementation(async ({ where, create, update }) => ({
          key: where.key,
          value: create?.value ?? update?.value,
        })),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-log-uuid-2' }),
      },
    };

    mockLedger = {};

    settingsService = new SettingsService(mockPrisma as unknown as PrismaService);
    auditService = new AuditService(mockPrisma as unknown as PrismaService);

    adminService = new AdminService(
      mockPrisma as unknown as PrismaService,
      mockLedger as unknown as LedgerService,
      settingsService,
      auditService,
    );
  });

  describe('Pre-transaction reason validation for trading.paused', () => {
    it('rejects pausing trading when reason is missing and performs zero writes', async () => {
      await expect(
        adminService.updateSetting('trading.paused', 'true', 'super-admin-uuid-1'),
      ).rejects.toThrow(BadRequestException);

      await expect(
        adminService.updateSetting('trading.paused', 'true', 'super-admin-uuid-1'),
      ).rejects.toThrow('A reason is required when pausing or resuming trading.');

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockTxClient.systemSetting.upsert).not.toHaveBeenCalled();
      expect(mockTxClient.auditLog.create).not.toHaveBeenCalled();
      expect(transactionCommitted).toBe(false);
      expect(transactionRolledBack).toBe(false);
    });

    it('rejects pausing trading when reason is empty or whitespace-only', async () => {
      await expect(
        adminService.updateSetting('trading.paused', 'true', 'super-admin-uuid-1', '   '),
      ).rejects.toThrow('A reason is required when pausing or resuming trading.');

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects resuming trading when reason is missing', async () => {
      await expect(
        adminService.updateSetting('trading.paused', 'false', 'super-admin-uuid-1'),
      ).rejects.toThrow('A reason is required when pausing or resuming trading.');

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects emergency reason exceeding 500 characters before transaction initiation', async () => {
      const longReason = 'a'.repeat(501);

      await expect(
        adminService.updateSetting('trading.paused', 'true', 'super-admin-uuid-1', longReason),
      ).rejects.toThrow('Reason must not exceed 500 characters.');

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('Atomicity of setting update and audit log in one transaction', () => {
    it('successful pause writes setting and audit entry using the exact same transaction client', async () => {
      const result = await adminService.updateSetting(
        'trading.paused',
        'true',
        'super-admin-uuid-1',
        'FENEGOSIDA rate discrepancy emergency halt',
      );

      expect(result).toEqual({ key: 'trading.paused', value: 'true' });
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);

      // Verify setting read used the transaction client
      expect(mockTxClient.systemSetting.findUnique).toHaveBeenCalledWith({
        where: { key: 'trading.paused' },
      });

      // Verify setting upsert used the exact transaction client
      expect(mockTxClient.systemSetting.upsert).toHaveBeenCalledWith({
        where: { key: 'trading.paused' },
        create: { key: 'trading.paused', value: 'true', updatedById: 'super-admin-uuid-1' },
        update: { value: 'true', updatedById: 'super-admin-uuid-1' },
      });

      // Verify audit insertion used the exact transaction client
      expect(mockTxClient.auditLog.create).toHaveBeenCalledWith({
        data: {
          actorId: 'super-admin-uuid-1',
          action: 'SETTING_CHANGED',
          entityType: 'SystemSetting',
          entityId: 'trading.paused',
          metadata: {
            before: 'false',
            after: 'true',
            reason: 'FENEGOSIDA rate discrepancy emergency halt',
          },
          ip: null,
        },
      });

      // Verify transaction committed successfully
      expect(transactionCommitted).toBe(true);
      expect(transactionRolledBack).toBe(false);
    });

    it('successful resume writes setting and audit entry using the exact same transaction client', async () => {
      mockTxClient.systemSetting.findUnique.mockResolvedValue({ key: 'trading.paused', value: 'true' });

      const result = await adminService.updateSetting(
        'trading.paused',
        'false',
        'super-admin-uuid-1',
        'Rate feed restored and reconciled',
      );

      expect(result).toEqual({ key: 'trading.paused', value: 'false' });
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);

      expect(mockTxClient.systemSetting.upsert).toHaveBeenCalledWith({
        where: { key: 'trading.paused' },
        create: { key: 'trading.paused', value: 'false', updatedById: 'super-admin-uuid-1' },
        update: { value: 'false', updatedById: 'super-admin-uuid-1' },
      });

      expect(mockTxClient.auditLog.create).toHaveBeenCalledWith({
        data: {
          actorId: 'super-admin-uuid-1',
          action: 'SETTING_CHANGED',
          entityType: 'SystemSetting',
          entityId: 'trading.paused',
          metadata: {
            before: 'true',
            after: 'false',
            reason: 'Rate feed restored and reconciled',
          },
          ip: null,
        },
      });

      expect(transactionCommitted).toBe(true);
      expect(transactionRolledBack).toBe(false);
    });

    it('audit insertion failure causes transaction rollback and fails entire operation', async () => {
      mockTxClient.auditLog.create.mockRejectedValue(new Error('Audit log table constraint failure'));

      await expect(
        adminService.updateSetting(
          'trading.paused',
          'true',
          'super-admin-uuid-1',
          'Emergency rate halt',
        ),
      ).rejects.toThrow('Audit log table constraint failure');

      // Verify setting upsert was attempted in the transaction
      expect(mockTxClient.systemSetting.upsert).toHaveBeenCalledTimes(1);

      // Verify transaction rolled back and did NOT commit
      expect(transactionCommitted).toBe(false);
      expect(transactionRolledBack).toBe(true);
    });

    it('setting upsert failure prevents audit insertion and rolls back transaction', async () => {
      mockTxClient.systemSetting.upsert.mockRejectedValue(new Error('Database disk full or locked'));

      await expect(
        adminService.updateSetting(
          'trading.paused',
          'true',
          'super-admin-uuid-1',
          'Emergency rate halt',
        ),
      ).rejects.toThrow('Database disk full or locked');

      // Audit insertion was never reached
      expect(mockTxClient.auditLog.create).not.toHaveBeenCalled();

      // Transaction rolled back and did not commit
      expect(transactionCommitted).toBe(false);
      expect(transactionRolledBack).toBe(true);
    });
  });

  describe('Unrelated settings compatibility', () => {
    it('allows updating non-financial settings without requiring a reason (preserving compatibility)', async () => {
      const result = await adminService.updateSetting('pricing.max_rate_age_hours', '48', 'super-admin-uuid-1');

      expect(result).toEqual({ key: 'pricing.max_rate_age_hours', value: '48' });
      expect(mockPrisma.systemSetting.upsert).toHaveBeenCalledWith({
        where: { key: 'pricing.max_rate_age_hours' },
        create: { key: 'pricing.max_rate_age_hours', value: '48', updatedById: 'super-admin-uuid-1' },
        update: { value: '48', updatedById: 'super-admin-uuid-1' },
      });

      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: {
          actorId: 'super-admin-uuid-1',
          action: 'SETTING_CHANGED',
          entityType: 'SystemSetting',
          entityId: 'pricing.max_rate_age_hours',
          metadata: {
            before: '72',
            after: '48',
          },
          ip: null,
        },
      });

      // Does not wrap non-financial settings in interactive transaction
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('captures optional reason when provided for non-financial settings', async () => {
      const result = await adminService.updateSetting(
        'pricing.max_rate_age_hours',
        '36',
        'super-admin-uuid-1',
        'Weekend buffer policy',
      );

      expect(result).toEqual({ key: 'pricing.max_rate_age_hours', value: '36' });

      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: {
          actorId: 'super-admin-uuid-1',
          action: 'SETTING_CHANGED',
          entityType: 'SystemSetting',
          entityId: 'pricing.max_rate_age_hours',
          metadata: {
            before: '72',
            after: '36',
            reason: 'Weekend buffer policy',
          },
          ip: null,
        },
      });
    });

    it('updates financial policy settings atomically in an interactive transaction with audit log', async () => {
      mockTxClient.systemSetting.findUnique.mockResolvedValue({ key: 'fee.buy_fixed_amount_percent', value: '5' });
      mockTxClient.systemSetting.upsert.mockResolvedValue({ key: 'fee.buy_fixed_amount_percent', value: '3' });

      const result = await adminService.updateSetting(
        'fee.buy_fixed_amount_percent',
        '3',
        'super-admin-uuid-1',
        'Competitive rate revision',
      );

      expect(result).toEqual({ key: 'fee.buy_fixed_amount_percent', value: '3' });
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockTxClient.systemSetting.upsert).toHaveBeenCalledWith({
        where: { key: 'fee.buy_fixed_amount_percent' },
        create: { key: 'fee.buy_fixed_amount_percent', value: '3', updatedById: 'super-admin-uuid-1' },
        update: { value: '3', updatedById: 'super-admin-uuid-1' },
      });
      expect(mockTxClient.auditLog.create).toHaveBeenCalledWith({
        data: {
          actorId: 'super-admin-uuid-1',
          action: 'SETTING_CHANGED',
          entityType: 'SystemSetting',
          entityId: 'fee.buy_fixed_amount_percent',
          metadata: {
            before: '5',
            after: '3',
            reason: 'Competitive rate revision',
          },
          ip: null,
        },
      });
    });
  });
});
