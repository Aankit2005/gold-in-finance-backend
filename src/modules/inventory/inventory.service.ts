import { BadRequestException, Injectable } from '@nestjs/common';
import { DomainError, GOLD_SCALE, formatScaled, parseScaled, trimDecimal } from '../../common/money';
import { gramsStr } from '../../common/utils/format';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { DepositInventoryDto } from './dto/inventory.dto';

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Calculates physical inventory and customer backing coverage according to business rules:
   *   Customer liabilities = SUM(wallet.availableUnits + wallet.reservedUnits)
   *   Physical inventory   = total incoming movements - total outgoing movements
   *   Backed gold          = MIN(physical inventory, customer liabilities)
   *   Unbacked exposure    = MAX(0, customer liabilities - physical inventory)
   *   Replenishment req    = unbacked exposure
   *   Coverage percentage  = (physical inventory / customer liabilities) * 100% (or 100% when liabilities = 0)
   */
  async getExposure() {
    const [walletsAgg, incomingAgg, outgoingAgg, lastMovement] = await Promise.all([
      this.prisma.goldWallet.aggregate({
        _sum: { availableUnits: true, reservedUnits: true },
      }),
      this.prisma.physicalGoldInventoryMovement.aggregate({
        where: { direction: 'IN' },
        _sum: { goldUnits: true },
      }),
      this.prisma.physicalGoldInventoryMovement.aggregate({
        where: { direction: 'OUT' },
        _sum: { goldUnits: true },
      }),
      this.prisma.physicalGoldInventoryMovement.findFirst({
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const available = walletsAgg._sum.availableUnits ?? 0n;
    const reserved = walletsAgg._sum.reservedUnits ?? 0n;
    const customerLiabilitiesUnits = available + reserved;

    const totalIncomingUnits = incomingAgg._sum.goldUnits ?? 0n;
    const totalOutgoingUnits = outgoingAgg._sum.goldUnits ?? 0n;
    const physicalInventoryUnits = totalIncomingUnits > totalOutgoingUnits ? totalIncomingUnits - totalOutgoingUnits : 0n;

    // Backed gold = MIN(physical inventory, customer liabilities)
    const backedGoldUnits = physicalInventoryUnits < customerLiabilitiesUnits ? physicalInventoryUnits : customerLiabilitiesUnits;

    // Unbacked exposure = MAX(0, customer liabilities - physical inventory)
    const unbackedExposureUnits = customerLiabilitiesUnits > physicalInventoryUnits ? customerLiabilitiesUnits - physicalInventoryUnits : 0n;

    // Replenishment requirement = unbacked exposure
    const replenishmentRequirementUnits = unbackedExposureUnits;

    // Coverage percentage: min(physical inventory, customer liabilities) / customer liabilities * 100
    // Exactly 100% when liabilities = 0. Never exceeds 100%.
    let coveragePercent: string;
    if (customerLiabilitiesUnits === 0n) {
      coveragePercent = '100';
    } else {
      // (backedGoldUnits * 10000n) / customerLiabilitiesUnits gives basis points (0 to 10000)
      const basisPoints = (backedGoldUnits * 10000n) / customerLiabilitiesUnits;
      const whole = basisPoints / 100n;
      const fraction = (basisPoints % 100n).toString().padStart(2, '0');
      coveragePercent = fraction === '00' ? whole.toString() : `${whole}.${fraction}`;
    }

    return {
      physicalInventoryGrams: gramsStr(physicalInventoryUnits),
      customerLiabilitiesGrams: gramsStr(customerLiabilitiesUnits),
      customerAvailableGrams: gramsStr(available),
      customerReservedGrams: gramsStr(reserved),
      physicallyBackedGrams: gramsStr(backedGoldUnits),
      unbackedExposureGrams: gramsStr(unbackedExposureUnits),
      replenishmentRequirementGrams: gramsStr(replenishmentRequirementUnits),
      backingCoveragePercent: coveragePercent,
      lastMovementAt: lastMovement?.createdAt ?? null,
    };
  }

  /**
   * Paginated, immutable audit trail of physical gold inventory movements.
   */
  async listMovements(page: number, limit: number) {
    const [rows, total] = await Promise.all([
      this.prisma.physicalGoldInventoryMovement.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.physicalGoldInventoryMovement.count(),
    ]);

    return {
      page,
      limit,
      total,
      items: rows.map((m) => ({
        id: m.id,
        type: m.type,
        direction: m.direction,
        goldGrams: gramsStr(m.goldUnits),
        purity: m.purity,
        barRef: m.barRef,
        vaultLocation: m.vaultLocation,
        referenceId: m.referenceId,
        notes: m.notes,
        actorId: m.actorId,
        createdAt: m.createdAt,
      })),
    };
  }

  /**
   * Records an owner physical gold deposit (initial capital or replenishment).
   * Validates positive quantity and records an atomic movement + audit log.
   */
  async deposit(actorId: string, dto: DepositInventoryDto) {
    const goldUnits = parseScaled(dto.grams, GOLD_SCALE, 'Gold quantity');
    if (goldUnits <= 0n) {
      throw new DomainError('INVALID_AMOUNT', 'Gold quantity must be greater than zero.');
    }

    const trimmedNotes = dto.notes.trim();
    if (trimmedNotes.length < 3) {
      throw new BadRequestException('A descriptive note is required for physical inventory deposits.');
    }

    return this.prisma.$transaction(async (tx) => {
      const movement = await tx.physicalGoldInventoryMovement.create({
        data: {
          type: dto.type,
          direction: 'IN',
          goldUnits,
          purity: dto.purity?.trim() || '24K',
          barRef: dto.barRef?.trim() || null,
          vaultLocation: dto.vaultLocation?.trim() || 'PRIMARY_VAULT',
          notes: trimmedNotes,
          actorId,
        },
      });

      await this.audit.log(
        {
          actorId,
          action: `INVENTORY_${dto.type}`,
          entityType: 'PhysicalGoldInventoryMovement',
          entityId: movement.id,
          metadata: {
            direction: 'IN',
            goldGrams: gramsStr(goldUnits),
            purity: movement.purity,
            vaultLocation: movement.vaultLocation,
            notes: trimmedNotes,
          },
        },
        tx,
      );

      return {
        id: movement.id,
        type: movement.type,
        direction: movement.direction,
        goldGrams: gramsStr(movement.goldUnits),
        purity: movement.purity,
        vaultLocation: movement.vaultLocation,
        notes: movement.notes,
        createdAt: movement.createdAt,
      };
    });
  }
}
