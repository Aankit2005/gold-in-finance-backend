import { BadRequestException } from '@nestjs/common';
import { InventoryService } from './inventory.service';
import { DomainError } from '../../common/money';

describe('InventoryService - Physical Gold Inventory & Exposure Management (BACKEND-05)', () => {
  let service: InventoryService;
  let mockPrisma: any;
  let mockAudit: any;

  beforeEach(() => {
    mockPrisma = {
      goldWallet: {
        aggregate: jest.fn(),
      },
      physicalGoldInventoryMovement: {
        aggregate: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
      },
      $transaction: jest.fn(async (cb) => cb(mockPrisma)),
    };

    mockAudit = {
      log: jest.fn().mockResolvedValue(undefined),
    };

    service = new InventoryService(mockPrisma, mockAudit);
  });

  describe('1 & 2. Owner Deposits: Initial 20g Capital and Replenishment', () => {
    it('records initial 20g owner capital deposit with correct units, direction, and audit log', async () => {
      const depositDto = {
        type: 'OWNER_INITIAL_CAPITAL' as const,
        grams: '20',
        purity: '24K',
        barRef: 'BAR-001',
        vaultLocation: 'KATHMANDU_CENTRAL_VAULT',
        notes: 'Initial owner investment in physical gold',
      };

      mockPrisma.physicalGoldInventoryMovement.create.mockImplementation(async ({ data }: any) => ({
        id: 'movement-1',
        ...data,
        createdAt: new Date('2026-11-28T10:00:00Z'),
      }));

      const result = await service.deposit('owner-admin-uuid', depositDto);

      expect(result.id).toBe('movement-1');
      expect(result.type).toBe('OWNER_INITIAL_CAPITAL');
      expect(result.direction).toBe('IN');
      expect(result.goldGrams).toBe('20.000000000000');
      expect(result.purity).toBe('24K');
      expect(result.vaultLocation).toBe('KATHMANDU_CENTRAL_VAULT');

      expect(mockPrisma.physicalGoldInventoryMovement.create).toHaveBeenCalledWith({
        data: {
          type: 'OWNER_INITIAL_CAPITAL',
          direction: 'IN',
          goldUnits: 20_000_000_000_000n, // 20g with 12 decimals
          purity: '24K',
          barRef: 'BAR-001',
          vaultLocation: 'KATHMANDU_CENTRAL_VAULT',
          notes: 'Initial owner investment in physical gold',
          actorId: 'owner-admin-uuid',
        },
      });

      expect(mockAudit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'owner-admin-uuid',
          action: 'INVENTORY_OWNER_INITIAL_CAPITAL',
          entityType: 'PhysicalGoldInventoryMovement',
          entityId: 'movement-1',
        }),
        mockPrisma,
      );
    });

    it('records subsequent replenishment deposit', async () => {
      const replenishmentDto = {
        type: 'OWNER_REPLENISHMENT' as const,
        grams: '10.5',
        notes: 'Replenishing vault inventory after high customer demand',
      };

      mockPrisma.physicalGoldInventoryMovement.create.mockImplementation(async ({ data }: any) => ({
        id: 'movement-2',
        ...data,
        createdAt: new Date('2026-11-28T11:00:00Z'),
      }));

      const result = await service.deposit('owner-admin-uuid', replenishmentDto);

      expect(result.type).toBe('OWNER_REPLENISHMENT');
      expect(result.goldGrams).toBe('10.500000000000');
      expect(result.vaultLocation).toBe('PRIMARY_VAULT'); // Default vault
    });
  });

  describe('3. Exposure Math: 20g Physical Inventory and 20g Customer Liabilities', () => {
    it('reports 100% backing, 0g unbacked exposure, and 0g replenishment requirement', async () => {
      mockPrisma.goldWallet.aggregate.mockResolvedValue({
        _sum: { availableUnits: 15_000_000_000_000n, reservedUnits: 5_000_000_000_000n }, // Total 20g
      });
      mockPrisma.physicalGoldInventoryMovement.aggregate.mockImplementation(async ({ where }: any) => {
        if (where.direction === 'IN') return { _sum: { goldUnits: 20_000_000_000_000n } }; // 20g in
        return { _sum: { goldUnits: 0n } }; // 0g out
      });
      mockPrisma.physicalGoldInventoryMovement.findFirst.mockResolvedValue({
        createdAt: new Date('2026-11-28T12:00:00Z'),
      });

      const exp = await service.getExposure();

      expect(exp.physicalInventoryGrams).toBe('20.000000000000');
      expect(exp.customerLiabilitiesGrams).toBe('20.000000000000');
      expect(exp.customerAvailableGrams).toBe('15.000000000000');
      expect(exp.customerReservedGrams).toBe('5.000000000000');
      expect(exp.physicallyBackedGrams).toBe('20.000000000000');
      expect(exp.unbackedExposureGrams).toBe('0.000000000000');
      expect(exp.replenishmentRequirementGrams).toBe('0.000000000000');
      expect(exp.backingCoveragePercent).toBe('100');
      expect(exp.lastMovementAt).toEqual(new Date('2026-11-28T12:00:00Z'));
    });
  });

  describe('4. Exposure Math: 20g Physical Inventory and 23g Customer Liabilities', () => {
    it('reports exactly 3g unbacked exposure, 3g replenishment requirement, and 86.95% coverage', async () => {
      mockPrisma.goldWallet.aggregate.mockResolvedValue({
        _sum: { availableUnits: 23_000_000_000_000n, reservedUnits: 0n }, // 23g liabilities
      });
      mockPrisma.physicalGoldInventoryMovement.aggregate.mockImplementation(async ({ where }: any) => {
        if (where.direction === 'IN') return { _sum: { goldUnits: 20_000_000_000_000n } }; // 20g in
        return { _sum: { goldUnits: 0n } };
      });
      mockPrisma.physicalGoldInventoryMovement.findFirst.mockResolvedValue(null);

      const exp = await service.getExposure();

      expect(exp.physicalInventoryGrams).toBe('20.000000000000');
      expect(exp.customerLiabilitiesGrams).toBe('23.000000000000');
      expect(exp.physicallyBackedGrams).toBe('20.000000000000'); // Min(20, 23) = 20
      expect(exp.unbackedExposureGrams).toBe('3.000000000000'); // Max(0, 23 - 20) = 3
      expect(exp.replenishmentRequirementGrams).toBe('3.000000000000');
      // 20 / 23 * 100 = 86.9565% -> 86.95%
      expect(exp.backingCoveragePercent).toBe('86.95');
    });
  });

  describe('5. Zero Physical Inventory with Positive Customer Liabilities', () => {
    it('reports 0% coverage and replenishment requirement equal to total liabilities', async () => {
      mockPrisma.goldWallet.aggregate.mockResolvedValue({
        _sum: { availableUnits: 5_000_000_000_000n, reservedUnits: 0n }, // 5g
      });
      mockPrisma.physicalGoldInventoryMovement.aggregate.mockResolvedValue({
        _sum: { goldUnits: 0n },
      });
      mockPrisma.physicalGoldInventoryMovement.findFirst.mockResolvedValue(null);

      const exp = await service.getExposure();

      expect(exp.physicalInventoryGrams).toBe('0.000000000000');
      expect(exp.customerLiabilitiesGrams).toBe('5.000000000000');
      expect(exp.physicallyBackedGrams).toBe('0.000000000000');
      expect(exp.unbackedExposureGrams).toBe('5.000000000000');
      expect(exp.replenishmentRequirementGrams).toBe('5.000000000000');
      expect(exp.backingCoveragePercent).toBe('0');
    });
  });

  describe('6. Zero Customer Liabilities', () => {
    it('reports 100% coverage when liabilities are zero regardless of physical inventory', async () => {
      mockPrisma.goldWallet.aggregate.mockResolvedValue({
        _sum: { availableUnits: 0n, reservedUnits: 0n },
      });
      mockPrisma.physicalGoldInventoryMovement.aggregate.mockImplementation(async ({ where }: any) => {
        if (where.direction === 'IN') return { _sum: { goldUnits: 20_000_000_000_000n } };
        return { _sum: { goldUnits: 0n } };
      });
      mockPrisma.physicalGoldInventoryMovement.findFirst.mockResolvedValue(null);

      const exp = await service.getExposure();

      expect(exp.customerLiabilitiesGrams).toBe('0.000000000000');
      expect(exp.unbackedExposureGrams).toBe('0.000000000000');
      expect(exp.replenishmentRequirementGrams).toBe('0.000000000000');
      expect(exp.backingCoveragePercent).toBe('100');
    });
  });

  describe('6b. Physical Inventory Exceeds Customer Liabilities (Over-collateralization)', () => {
    it('caps coverage at exactly 100% when physical inventory exceeds liabilities (e.g. 25g vs 20g)', async () => {
      mockPrisma.goldWallet.aggregate.mockResolvedValue({
        _sum: { availableUnits: 20_000_000_000_000n, reservedUnits: 0n }, // 20g liabilities
      });
      mockPrisma.physicalGoldInventoryMovement.aggregate.mockImplementation(async ({ where }: any) => {
        if (where.direction === 'IN') return { _sum: { goldUnits: 25_000_000_000_000n } }; // 25g inventory
        return { _sum: { goldUnits: 0n } };
      });
      mockPrisma.physicalGoldInventoryMovement.findFirst.mockResolvedValue(null);

      const exp = await service.getExposure();

      expect(exp.physicalInventoryGrams).toBe('25.000000000000');
      expect(exp.customerLiabilitiesGrams).toBe('20.000000000000');
      expect(exp.physicallyBackedGrams).toBe('20.000000000000'); // Capped at customerLiabilities
      expect(exp.unbackedExposureGrams).toBe('0.000000000000');
      expect(exp.replenishmentRequirementGrams).toBe('0.000000000000');
      expect(exp.backingCoveragePercent).toBe('100'); // Never exceeds 100%
    });
  });

  describe('7. Reserved Customer Gold Included Exactly Once', () => {
    it('combines available and reserved gold without double counting', async () => {
      mockPrisma.goldWallet.aggregate.mockResolvedValue({
        _sum: { availableUnits: 7_000_000_000_000n, reservedUnits: 3_000_000_000_000n }, // 7g avail + 3g reserved = 10g
      });
      mockPrisma.physicalGoldInventoryMovement.aggregate.mockResolvedValue({
        _sum: { goldUnits: 10_000_000_000_000n },
      });
      mockPrisma.physicalGoldInventoryMovement.findFirst.mockResolvedValue(null);

      const exp = await service.getExposure();

      expect(exp.customerAvailableGrams).toBe('7.000000000000');
      expect(exp.customerReservedGrams).toBe('3.000000000000');
      expect(exp.customerLiabilitiesGrams).toBe('10.000000000000');
    });
  });

  describe('8. Input Validation: Zero, Negative and Invalid Movements', () => {
    it('rejects zero grams', async () => {
      await expect(
        service.deposit('admin-1', {
          type: 'OWNER_REPLENISHMENT',
          grams: '0',
          notes: 'Testing zero deposit',
        }),
      ).rejects.toThrow('Gold quantity must be greater than zero.');
    });

    it('rejects negative grams', async () => {
      await expect(
        service.deposit('admin-1', {
          type: 'OWNER_REPLENISHMENT',
          grams: '-5',
          notes: 'Testing negative deposit',
        }),
      ).rejects.toThrow();
    });

    it('rejects short or empty notes', async () => {
      await expect(
        service.deposit('admin-1', {
          type: 'OWNER_REPLENISHMENT',
          grams: '5',
          notes: '  ',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
