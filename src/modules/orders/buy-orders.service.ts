import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { BuyOrder, PaymentOrder } from '@prisma/client';
import { DomainError } from '../../common/money';
import { gramsStr, nprStr, priceStr } from '../../common/utils/format';
import { isUniqueViolation } from '../../common/utils/prisma-errors';
import { PrismaService } from '../../prisma/prisma.service';
import { GoldPricingService } from '../gold-pricing/gold-pricing.service';
import { SettingsService } from '../settings/settings.service';
import { TradeEligibilityService } from '../users/trade-eligibility.service';
import { randomUUID } from 'crypto';

type OrderWithPayment = BuyOrder & { payment: PaymentOrder | null };

@Injectable()
export class BuyOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: GoldPricingService,
    private readonly settings: SettingsService,
    private readonly eligibility: TradeEligibilityService,
  ) {}

  /**
   * Turns a valid quote into a pending order + payment request.
   * Safe to retry: the same Idempotency-Key always returns the same order.
   */
  async place(userId: string, quoteId: string, idempotencyKey: string) {
    const existing = await this.find(userId, idempotencyKey);
    if (existing) return this.present(existing);

    await this.eligibility.assertCanTrade(userId);
    await this.pricing.getTradableRate(); // blocks if trading is paused / rate is too old
    const windowMinutes = await this.settings.getInt('payments.window_minutes');

    try {
      const order = await this.prisma.$transaction(async (tx) => {
        const quote = await tx.goldQuote.findUnique({ where: { id: quoteId } });
        if (!quote || quote.userId !== userId || quote.side !== 'BUY') {
          throw new DomainError('QUOTE_NOT_FOUND', 'Quote not found.');
        }
        const now = new Date();
        if (quote.expiresAt <= now) throw new DomainError('QUOTE_EXPIRED', 'This quote has expired. Please get a new one.');

        // Atomically claim the quote: only one order can ever use it.
        const claimed = await tx.goldQuote.updateMany({ where: { id: quote.id, usedAt: null }, data: { usedAt: now } });
        if (claimed.count !== 1) throw new DomainError('QUOTE_USED', 'This quote has already been used.');

        const expiresAt = new Date(now.getTime() + windowMinutes * 60_000);
        return tx.buyOrder.create({
          data: {
            userId,
            quoteId,
            idempotencyKey,
            status: 'PENDING_PAYMENT',
            goldUnits: quote.goldUnits,
            totalPaisa: quote.totalPaisa,
            feePaisa: quote.feePaisa,
            goldValuePaisa: quote.grossPaisa,
            pricePerGramUnits: quote.pricePerGramUnits,
            expiresAt,
            payment: {
              create: {
                provider: 'MOCK',
                providerRef: `mock_${randomUUID()}`,
                amountPaisa: quote.totalPaisa,
                status: 'PENDING',
                expiresAt,
              },
            },
          },
          include: { payment: true },
        });
      });
      return this.present(order);
    } catch (e) {
      if (isUniqueViolation(e)) {
        const raced = await this.find(userId, idempotencyKey);
        if (raced) return this.present(raced);
      }
      throw e;
    }
  }

  async get(userId: string, orderId: string) {
    let order = await this.prisma.buyOrder.findUnique({ where: { id: orderId }, include: { payment: true } });
    if (!order || order.userId !== userId) throw new NotFoundException('Order not found.');
    // Lazy expiry: an unpaid order past its window becomes EXPIRED.
    if (order.status === 'PENDING_PAYMENT' && order.expiresAt <= new Date()) {
      await this.prisma.$transaction([
        this.prisma.buyOrder.updateMany({ where: { id: order.id, status: 'PENDING_PAYMENT' }, data: { status: 'EXPIRED' } }),
        this.prisma.paymentOrder.updateMany({ where: { buyOrderId: order.id, status: 'PENDING' }, data: { status: 'EXPIRED' } }),
      ]);
      order = await this.prisma.buyOrder.findUniqueOrThrow({ where: { id: orderId }, include: { payment: true } });
    }
    return this.present(order);
  }

  private find(userId: string, idempotencyKey: string): Promise<OrderWithPayment | null> {
    return this.prisma.buyOrder.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
      include: { payment: true },
    });
  }

  private present(o: OrderWithPayment) {
    return {
      orderId: o.id,
      status: o.status,
      goldGrams: gramsStr(o.goldUnits),
      pricePerGramNpr: priceStr(o.pricePerGramUnits),
      goldValueNpr: nprStr(o.goldValuePaisa),
      platformFeeNpr: nprStr(o.feePaisa),
      totalPayableNpr: nprStr(o.totalPaisa),
      expiresAt: o.expiresAt,
      completedAt: o.completedAt,
      payment: o.payment && {
        provider: o.payment.provider,
        reference: o.payment.providerRef,
        status: o.payment.status,
        expiresAt: o.payment.expiresAt,
        demo: true,
        demoHint: 'DEMO: call POST /api/v1/demo/payments/{reference}/simulate to pay.',
      },
    };
  }
}
