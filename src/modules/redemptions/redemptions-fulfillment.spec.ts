import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RedemptionsService } from './redemptions.service';
import { DomainError } from '../../common/money';

describe('RedemptionsService - Physical Redemption & Inventory Fulfillment (BACKEND-07)', () => {
  let service: RedemptionsService;
  let mockPrisma: any;
  let mockLedger: any;
  let mockSettings: any;
  let mockEligibility: any;
  let mockAudit: any;

  beforeEach(() => {
    mockPrisma = {
      $transaction: jest.fn(async (cb) => cb(mockPrisma)),
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'req-1' }]),
      physicalGoldRequest: {
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
      },
      goldWallet: {
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
      },
      user: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'user-1', phone: '+9779812345678' }),
      },
      goldTransaction: {
        create: jest.fn(),
      },
      physicalGoldInventoryMovement: {
        findUnique: jest.fn(),
        aggregate: jest.fn(),
        create: jest.fn(),
      },
    };

    mockLedger = {
      postRedemption: jest.fn().mockResolvedValue('journal-redemption-1'),
    };

    mockSettings = {
      getBool: jest.fn().mockImplementation(async (key: string) => {
        if (key === 'redemption.enabled') return true;
        if (key === 'trading.paused') return false;
        return false;
      }),
      get: jest.fn().mockResolvedValue('5'), // min 5g
    };

    mockEligibility = {
      assertCanTrade: jest.fn().mockResolvedValue(undefined),
    };

    mockAudit = {
      log: jest.fn().mockResolvedValue(undefined),
    };

    service = new RedemptionsService(mockPrisma, mockLedger, mockSettings, mockEligibility, mockAudit);
  });

  describe('1. Redemption request does not deduct physical inventory', () => {
    it('creates redemption request and reserves customer wallet gold without creating inventory movement', async () => {
      mockPrisma.goldWallet.findUniqueOrThrow.mockResolvedValue({
        availableUnits: 10_000_000_000_000n, // 10g available
        reservedUnits: 0n,
      });

      mockPrisma.physicalGoldRequest.create.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        goldUnits: 5_000_000_000_000n, // 5g
        status: 'PENDING',
        method: 'PICKUP',
        location: 'KATHMANDU',
        contactPhone: '+9779812345678',
        createdAt: new Date(),
      });

      const res = await service.request(
        'user-1',
        { grams: '5', method: 'PICKUP', location: 'KATHMANDU' },
        'idempotency-key-12345',
      );

      expect(res.status).toBe('PENDING');
      expect(res.goldGrams).toBe('5.000000000000');

      // Verify wallet was reserved
      expect(mockPrisma.goldWallet.update).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        data: {
          availableUnits: { decrement: 5_000_000_000_000n },
          reservedUnits: { increment: 5_000_000_000_000n },
        },
      });

      // Verify physical inventory movement was NEVER called
      expect(mockPrisma.physicalGoldInventoryMovement.create).not.toHaveBeenCalled();
    });
  });

  describe('2. Redemption approval does not deduct physical inventory', () => {
    it('transitions status to APPROVED without creating inventory movement', async () => {
      mockPrisma.physicalGoldRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'PENDING',
        goldUnits: 5_000_000_000_000n,
      });

      mockPrisma.physicalGoldRequest.update.mockResolvedValue({
        id: 'req-1',
        status: 'APPROVED',
        goldUnits: 5_000_000_000_000n,
        handledById: 'admin-1',
        handledAt: new Date(),
      });

      const res = await service.approve('req-1', 'admin-1', 'Approved for pickup');

      expect(res.status).toBe('APPROVED');
      expect(mockPrisma.physicalGoldRequest.update).toHaveBeenCalledWith({
        where: { id: 'req-1' },
        data: expect.objectContaining({
          status: 'APPROVED',
          handledById: 'admin-1',
          adminNote: 'Approved for pickup',
        }),
      });

      // Verify physical inventory movement was NOT created
      expect(mockPrisma.physicalGoldInventoryMovement.create).not.toHaveBeenCalled();
    });
  });

  describe('3. Successful fulfillment creates exactly one OUT movement and updates ledger/wallet', () => {
    it('deducts inventory atomically with PHYSICAL_REDEMPTION_OUT and marks redemption COMPLETED', async () => {
      const goldUnits = 5_000_000_000_000n; // 5g
      mockPrisma.physicalGoldRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'APPROVED',
        goldUnits,
      });
      mockPrisma.physicalGoldRequest.findUniqueOrThrow.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'APPROVED',
        goldUnits,
      });

      // Physical inventory check: 20g in, 0g out -> 20g available
      mockPrisma.physicalGoldInventoryMovement.findUnique.mockResolvedValue(null);
      mockPrisma.physicalGoldInventoryMovement.aggregate.mockImplementation(async ({ where }: any) => {
        if (where.direction === 'IN') return { _sum: { goldUnits: 20_000_000_000_000n } };
        return { _sum: { goldUnits: 0n } };
      });

      mockPrisma.goldWallet.findUniqueOrThrow.mockResolvedValue({
        userId: 'user-1',
        availableUnits: 0n,
        reservedUnits: goldUnits,
        costBasisPaisa: 500000n,
        feesBasisPaisa: 25000n,
      });

      mockPrisma.physicalGoldInventoryMovement.create.mockResolvedValue({
        id: 'movement-out-1',
        type: 'PHYSICAL_REDEMPTION_OUT',
        direction: 'OUT',
        goldUnits,
        redemptionId: 'req-1',
      });

      mockPrisma.physicalGoldRequest.update.mockResolvedValue({
        id: 'req-1',
        status: 'COMPLETED',
        goldUnits,
        completedAt: new Date(),
      });

      const res = await service.complete('req-1', 'admin-1', 'Handed over at Kathmandu vault');

      expect(res.status).toBe('COMPLETED');

      // Verify advisory lock was requested
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();

      // Verify physical inventory movement was created with PHYSICAL_REDEMPTION_OUT and direction OUT
      expect(mockPrisma.physicalGoldInventoryMovement.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: 'PHYSICAL_REDEMPTION_OUT',
          direction: 'OUT',
          goldUnits,
          redemptionId: 'req-1',
          referenceId: 'req-1',
          actorId: 'admin-1',
        }),
      });

      // Verify ledger was called
      expect(mockLedger.postRedemption).toHaveBeenCalledWith(
        mockPrisma,
        expect.objectContaining({
          requestId: 'req-1',
          userId: 'user-1',
          goldUnits,
        }),
      );

      // Verify wallet was updated
      expect(mockPrisma.goldWallet.update).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        data: expect.objectContaining({
          reservedUnits: { decrement: goldUnits },
        }),
      });

      // Verify audit log has inventory movement id
      expect(mockAudit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'admin-1',
          action: 'REDEMPTION_COMPLETED',
          metadata: expect.objectContaining({
            inventoryMovementId: 'movement-out-1',
          }),
        }),
        mockPrisma,
      );
    });
  });

  describe('4. Insufficient physical inventory prevents fulfillment', () => {
    it('throws INSUFFICIENT_PHYSICAL_INVENTORY and does not complete redemption or ledger', async () => {
      const goldUnits = 10_000_000_000_000n; // 10g requested
      mockPrisma.physicalGoldRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'APPROVED',
        goldUnits,
      });
      mockPrisma.physicalGoldRequest.findUniqueOrThrow.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'APPROVED',
        goldUnits,
      });

      // Physical inventory check: only 5g available
      mockPrisma.physicalGoldInventoryMovement.findUnique.mockResolvedValue(null);
      mockPrisma.physicalGoldInventoryMovement.aggregate.mockImplementation(async ({ where }: any) => {
        if (where.direction === 'IN') return { _sum: { goldUnits: 5_000_000_000_000n } };
        return { _sum: { goldUnits: 0n } };
      });

      await expect(service.complete('req-1', 'admin-1')).rejects.toThrow(
        /Insufficient physical gold inventory to fulfill redemption/,
      );

      // Verify neither inventory movement nor ledger entry was created
      expect(mockPrisma.physicalGoldInventoryMovement.create).not.toHaveBeenCalled();
      expect(mockLedger.postRedemption).not.toHaveBeenCalled();
      expect(mockPrisma.physicalGoldRequest.update).not.toHaveBeenCalled();
    });
  });

  describe('5. Duplicate fulfillment does not deduct inventory twice (Idempotency)', () => {
    it('rejects completion if an inventory movement already exists for this redemption', async () => {
      mockPrisma.physicalGoldRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'APPROVED',
        goldUnits: 5_000_000_000_000n,
      });
      mockPrisma.physicalGoldRequest.findUniqueOrThrow.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'APPROVED',
        goldUnits: 5_000_000_000_000n,
      });

      // Existing movement found
      mockPrisma.physicalGoldInventoryMovement.findUnique.mockResolvedValue({
        id: 'existing-out-1',
        redemptionId: 'req-1',
      });

      await expect(service.complete('req-1', 'admin-1')).rejects.toThrow(
        /Physical inventory has already been fulfilled for redemption request req-1/,
      );

      expect(mockPrisma.physicalGoldInventoryMovement.create).not.toHaveBeenCalled();
    });

    it('rejects completion if status is not APPROVED (e.g. already COMPLETED)', async () => {
      mockPrisma.physicalGoldRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'COMPLETED',
        goldUnits: 5_000_000_000_000n,
      });
      mockPrisma.physicalGoldRequest.findUniqueOrThrow.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'COMPLETED',
        goldUnits: 5_000_000_000_000n,
      });

      await expect(service.complete('req-1', 'admin-1')).rejects.toThrow(
        /Only approved requests can be completed/,
      );

      expect(mockPrisma.physicalGoldInventoryMovement.create).not.toHaveBeenCalled();
    });
  });

  describe('6. Rejection and cancellation do not deduct physical inventory', () => {
    it('cancelling a pending request releases reserved gold without inventory deduction', async () => {
      mockPrisma.physicalGoldRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'PENDING',
        goldUnits: 5_000_000_000_000n,
      });
      mockPrisma.physicalGoldRequest.update.mockResolvedValue({
        id: 'req-1',
        status: 'CANCELLED',
        goldUnits: 5_000_000_000_000n,
      });

      const res = await service.cancel('user-1', 'req-1');

      expect(res.status).toBe('CANCELLED');
      expect(mockPrisma.goldWallet.update).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        data: {
          reservedUnits: { decrement: 5_000_000_000_000n },
          availableUnits: { increment: 5_000_000_000_000n },
        },
      });
      expect(mockPrisma.physicalGoldInventoryMovement.create).not.toHaveBeenCalled();
    });

    it('rejecting an approved request releases reserved gold without inventory deduction', async () => {
      mockPrisma.physicalGoldRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'APPROVED',
        goldUnits: 5_000_000_000_000n,
      });
      mockPrisma.physicalGoldRequest.findUniqueOrThrow.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        status: 'APPROVED',
        goldUnits: 5_000_000_000_000n,
      });
      mockPrisma.physicalGoldRequest.update.mockResolvedValue({
        id: 'req-1',
        status: 'REJECTED',
        goldUnits: 5_000_000_000_000n,
      });

      const res = await service.reject('req-1', 'admin-1', 'ID verification failed');

      expect(res.status).toBe('REJECTED');
      expect(mockPrisma.goldWallet.update).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        data: {
          reservedUnits: { decrement: 5_000_000_000_000n },
          availableUnits: { increment: 5_000_000_000_000n },
        },
      });
      expect(mockPrisma.physicalGoldInventoryMovement.create).not.toHaveBeenCalled();
    });
  });
});
