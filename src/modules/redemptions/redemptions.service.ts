import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PhysicalGoldRequest, RedemptionStatus } from '@prisma/client';
import { DomainError, GOLD_SCALE, costBasisOut, formatScaled, parseScaled, trimDecimal } from '../../common/money';
import { gramsStr } from '../../common/utils/format';
import { normalizePhone } from '../../common/utils/identifier';
import { isUniqueViolation } from '../../common/utils/prisma-errors';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { LedgerService } from '../ledger/ledger.service';
import { SettingsService } from '../settings/settings.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';
import { CreateRedemptionDto } from './dto/redemption.dto';

/**
 * Physical gold requests.
 *   customer request -> PENDING (gold moves from "available" to "reserved", so it cannot be sold)
 *   admin approve    -> APPROVED
 *   admin complete   -> COMPLETED (gold is debited from the ledger: it left the locker)
 *   admin reject / customer cancel -> reserved gold is released back to "available"
 * Lock order is ALWAYS wallet first, then request, so concurrent actions cannot deadlock.
 */
@Injectable()
export class RedemptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly settings: SettingsService,
    private readonly eligibility: TradeEligibilityService,
    private readonly audit: AuditService,
  ) {}

  async config() {
    const [enabled, min, paused] = await Promise.all([
      this.settings.getBool('redemption.enabled'),
      this.settings.get('redemption.min_grams'),
      this.settings.getBool('trading.paused'),
    ]);
    return { enabled: enabled && !paused, minGrams: trimDecimal(formatScaled(parseScaled(min, GOLD_SCALE), GOLD_SCALE)) };
  }

  // ───────────── customer ─────────────

  async request(userId: string, dto: CreateRedemptionDto, idempotencyKey: string) {
    const existing = await this.prisma.physicalGoldRequest.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
    if (existing) return this.present(existing);

    const [redemptionEnabled, tradingPaused] = await Promise.all([
      this.settings.getBool('redemption.enabled'),
      this.settings.getBool('trading.paused'),
    ]);

    if (!redemptionEnabled || tradingPaused) {
      throw new DomainError('REDEMPTION_DISABLED', 'Physical gold requests are not available right now.');
    }
    await this.eligibility.assertCanTrade(userId);

    const units = parseScaled(dto.grams, GOLD_SCALE, 'Gold quantity');
    if (units === 0n) throw new DomainError('INVALID_AMOUNT', 'Gold quantity must be greater than zero.');
    const min = parseScaled(await this.settings.get('redemption.min_grams'), GOLD_SCALE);
    if (units < min) {
      throw new DomainError('BELOW_MIN_REDEMPTION', `Minimum physical gold request is ${trimDecimal(formatScaled(min, GOLD_SCALE))} grams.`);
    }

    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const contactPhone = dto.contactPhone ? normalizePhone(dto.contactPhone) : user.phone;
    if (!contactPhone) throw new BadRequestException('Enter a valid contact phone number.');

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        await this.lockWallet(tx, userId);
        const wallet = await tx.goldWallet.findUniqueOrThrow({ where: { userId } });
        if (wallet.availableUnits < units) {
          throw new DomainError('INSUFFICIENT_GOLD', 'You do not have enough available gold for this request.');
        }
        await tx.goldWallet.update({
          where: { userId },
          data: { availableUnits: { decrement: units }, reservedUnits: { increment: units } },
        });
        return tx.physicalGoldRequest.create({
          data: {
            userId,
            idempotencyKey,
            goldUnits: units,
            method: dto.method,
            location: dto.location.trim(),
            contactPhone,
            note: dto.note?.trim() || null,
          },
        });
      });
      return this.present(created);
    } catch (e) {
      if (isUniqueViolation(e)) {
        const raced = await this.prisma.physicalGoldRequest.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
        if (raced) return this.present(raced);
      }
      throw e;
    }
  }

  async listMine(userId: string, page: number, limit: number) {
    const [rows, total] = await Promise.all([
      this.prisma.physicalGoldRequest.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
      this.prisma.physicalGoldRequest.count({ where: { userId } }),
    ]);
    return { page, limit, total, items: rows.map((r) => this.present(r)) };
  }

  async cancel(userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockWallet(tx, userId);
      await tx.$queryRaw`SELECT id FROM physical_gold_requests WHERE id = ${id} FOR UPDATE`;
      const r = await tx.physicalGoldRequest.findUnique({ where: { id } });
      if (!r || r.userId !== userId) throw new NotFoundException('Request not found.');
      if (r.status !== 'PENDING') throw new BadRequestException('Only requests that are still pending can be cancelled.');
      await this.release(tx, r);
      const updated = await tx.physicalGoldRequest.update({ where: { id }, data: { status: 'CANCELLED' } });
      return this.present(updated);
    });
  }

  // ───────────── admin ─────────────

  async adminList(status: RedemptionStatus | undefined, page: number, limit: number) {
    const where = status ? { status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.physicalGoldRequest.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { user: { select: { id: true, fullName: true, email: true, phone: true } } },
      }),
      this.prisma.physicalGoldRequest.count({ where }),
    ]);
    return { page, limit, total, items: rows.map((r) => ({ ...this.present(r), customer: r.user })) };
  }

  async approve(id: string, adminId: string, note?: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM physical_gold_requests WHERE id = ${id} FOR UPDATE`;
      const r = await tx.physicalGoldRequest.findUnique({ where: { id } });
      if (!r) throw new NotFoundException('Request not found.');
      if (r.status !== 'PENDING') throw new BadRequestException('Only pending requests can be approved.');
      const updated = await tx.physicalGoldRequest.update({
        where: { id },
        data: { status: 'APPROVED', handledById: adminId, handledAt: new Date(), adminNote: note?.trim() || null },
      });
      await this.audit.log({ actorId: adminId, action: 'REDEMPTION_APPROVED', entityType: 'PhysicalGoldRequest', entityId: id });
      return this.present(updated);
    });
  }

  /** Gold physically handed over / dispatched. Posts the ledger entry, creates physical inventory movement, and removes gold from wallet. */
  async complete(id: string, adminId: string, note?: string) {
    return this.prisma.$transaction(
      async (tx) => {
        // 1. Acquire transaction-level advisory lock on inventory to serialize concurrent fulfillments
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(987654321)`;

        // 2. Lock and retrieve the redemption request and customer wallet
        const r = await this.lockedRequest(tx, id);
        if (r.status !== 'APPROVED') throw new BadRequestException('Only approved requests can be completed.');

        // 3. Enforce idempotency: verify no inventory movement already exists for this redemption
        const existingMovement = await tx.physicalGoldInventoryMovement.findUnique({
          where: { redemptionId: r.id },
        });
        if (existingMovement) {
          throw new BadRequestException(`Physical inventory has already been fulfilled for redemption request ${id}.`);
        }

        // 4. Validate positive gold quantity
        if (r.goldUnits <= 0n) {
          throw new DomainError('INVALID_AMOUNT', 'Redemption gold quantity must be greater than zero.');
        }

        // 5. Calculate physical gold inventory (total IN - total OUT) within the lock
        const [incomingAgg, outgoingAgg] = await Promise.all([
          tx.physicalGoldInventoryMovement.aggregate({
            where: { direction: 'IN' },
            _sum: { goldUnits: true },
          }),
          tx.physicalGoldInventoryMovement.aggregate({
            where: { direction: 'OUT' },
            _sum: { goldUnits: true },
          }),
        ]);

        const totalIncoming = incomingAgg._sum.goldUnits ?? 0n;
        const totalOutgoing = outgoingAgg._sum.goldUnits ?? 0n;
        const availablePhysicalInventory = totalIncoming > totalOutgoing ? totalIncoming - totalOutgoing : 0n;

        if (availablePhysicalInventory < r.goldUnits) {
          throw new DomainError(
            'INSUFFICIENT_PHYSICAL_INVENTORY',
            `Insufficient physical gold inventory to fulfill redemption. Available: ${gramsStr(availablePhysicalInventory)}g, Requested: ${gramsStr(r.goldUnits)}g.`,
          );
        }

        // 6. Verify customer wallet reserved balance
        const wallet = await tx.goldWallet.findUniqueOrThrow({ where: { userId: r.userId } });
        if (wallet.reservedUnits < r.goldUnits) throw new Error(`Reserved gold is lower than request ${id}. Investigate before continuing.`);

        const totalOwned = wallet.availableUnits + wallet.reservedUnits;
        const basisOut = costBasisOut(wallet.costBasisPaisa, r.goldUnits, totalOwned);
        const feeBasisOut = costBasisOut(wallet.feesBasisPaisa, r.goldUnits, totalOwned);

        // 7. Post ledger entry
        const journalId = await this.ledger.postRedemption(tx, { requestId: r.id, userId: r.userId, goldUnits: r.goldUnits });

        // 8. Update customer wallet
        await tx.goldWallet.update({
          where: { userId: r.userId },
          data: {
            reservedUnits: { decrement: r.goldUnits },
            costBasisPaisa: { decrement: basisOut },
            feesBasisPaisa: { decrement: feeBasisOut },
          },
        });

        // 9. Record customer gold transaction
        await tx.goldTransaction.create({
          data: { userId: r.userId, type: 'REDEEM', goldUnits: r.goldUnits, nprPaisa: 0n, feePaisa: 0n, pricePerGramUnits: 0n, journalId },
        });

        // 10. Record immutable physical gold inventory deduction
        const inventoryMovement = await tx.physicalGoldInventoryMovement.create({
          data: {
            type: 'PHYSICAL_REDEMPTION_OUT',
            direction: 'OUT',
            goldUnits: r.goldUnits,
            purity: '24K',
            vaultLocation: 'PRIMARY_VAULT',
            referenceId: r.id,
            redemptionId: r.id,
            notes: note?.trim() || `Physical redemption fulfilled for request ${r.id}`,
            actorId: adminId,
          },
        });

        // 11. Update redemption status to COMPLETED
        const now = new Date();
        const updated = await tx.physicalGoldRequest.update({
          where: { id },
          data: {
            status: 'COMPLETED',
            completedAt: now,
            handledById: adminId,
            handledAt: now,
            journalId,
            ...(note?.trim() ? { adminNote: note.trim() } : {}),
          },
        });

        // 12. Audit logging with inventory movement metadata
        await this.audit.log(
          {
            actorId: adminId,
            action: 'REDEMPTION_COMPLETED',
            entityType: 'PhysicalGoldRequest',
            entityId: id,
            metadata: {
              grams: gramsStr(r.goldUnits),
              inventoryMovementId: inventoryMovement.id,
              remainingPhysicalGrams: gramsStr(availablePhysicalInventory - r.goldUnits),
            },
          },
          tx,
        );

        return this.present(updated);
      },
      { timeout: 15000, maxWait: 15000 },
    );
  }

  async reject(id: string, adminId: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lockedRequest(tx, id);
      if (r.status !== 'PENDING' && r.status !== 'APPROVED') throw new BadRequestException('This request can no longer be rejected.');
      await this.release(tx, r);
      const updated = await tx.physicalGoldRequest.update({
        where: { id },
        data: { status: 'REJECTED', adminNote: reason.trim(), handledById: adminId, handledAt: new Date() },
      });
      await this.audit.log({ actorId: adminId, action: 'REDEMPTION_REJECTED', entityType: 'PhysicalGoldRequest', entityId: id, metadata: { reason } });
      return this.present(updated);
    });
  }

  // ───────────── helpers ─────────────

  private async lockWallet(tx: Tx, userId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM gold_wallets WHERE "userId" = ${userId} FOR UPDATE`;
  }

  /** wallet lock -> request lock, in that order, then returns the freshly read request. */
  private async lockedRequest(tx: Tx, id: string): Promise<PhysicalGoldRequest> {
    const pre = await tx.physicalGoldRequest.findUnique({ where: { id } });
    if (!pre) throw new NotFoundException('Request not found.');
    await this.lockWallet(tx, pre.userId);
    await tx.$queryRaw`SELECT id FROM physical_gold_requests WHERE id = ${id} FOR UPDATE`;
    return tx.physicalGoldRequest.findUniqueOrThrow({ where: { id } });
  }

  /** Reserved gold goes back to available. */
  private async release(tx: Tx, r: PhysicalGoldRequest): Promise<void> {
    await tx.goldWallet.update({
      where: { userId: r.userId },
      data: { reservedUnits: { decrement: r.goldUnits }, availableUnits: { increment: r.goldUnits } },
    });
  }

  private present(r: PhysicalGoldRequest) {
    return {
      id: r.id,
      status: r.status,
      goldGrams: gramsStr(r.goldUnits),
      method: r.method,
      location: r.location,
      contactPhone: r.contactPhone,
      note: r.note,
      adminNote: r.adminNote,
      createdAt: r.createdAt,
      handledAt: r.handledAt,
      completedAt: r.completedAt,
    };
  }
}
