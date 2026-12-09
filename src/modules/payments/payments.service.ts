import { Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { isUniqueViolation } from '../../common/utils/prisma-errors';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { LedgerService } from '../ledger/ledger.service';
import { MockPaymentEvent, verifyMockEvent } from './mock-signature';

const PROVIDER = 'MOCK';

export type WebhookOutcome = 'FULFILLED' | 'PAYMENT_FAILED' | 'REFUND_REQUIRED' | 'IGNORED_NOT_PENDING' | 'AMOUNT_MISMATCH' | 'DUPLICATE';

/**
 * Handles payment-provider callbacks. A browser redirect is NEVER treated as proof of payment;
 * only a signed server-to-server event can complete an order.
 * Real providers (eSewa, Khalti, banks) will be added as adapters that verify the provider's own
 * signature / status API and then call `applyVerifiedPayment`.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly config: ConfigService,
  ) {}

  async handleMockWebhook(event: MockPaymentEvent, signature: string | undefined): Promise<{ outcome: WebhookOutcome }> {
    const secret = this.config.getOrThrow<string>('MOCK_PAYMENT_WEBHOOK_SECRET');
    const valid = verifyMockEvent(secret, event, signature);
    if (!valid) {
      await this.recordEvent(PROVIDER, event, false, 'INVALID_SIGNATURE');
      throw new UnauthorizedException('Invalid webhook signature.');
    }
    // Fast duplicate check; the unique key below is the real guarantee.
    const seen = await this.prisma.paymentWebhookEvent.findUnique({
      where: { provider_eventId: { provider: PROVIDER, eventId: event.eventId } },
    });
    if (seen) return { outcome: 'DUPLICATE' };

    try {
      const outcome = await this.applyVerifiedPayment(event);
      return { outcome };
    } catch (e) {
      if (isUniqueViolation(e)) {
        const nowSeen = await this.prisma.paymentWebhookEvent.findUnique({
          where: { provider_eventId: { provider: PROVIDER, eventId: event.eventId } },
        });
        if (nowSeen) return { outcome: 'DUPLICATE' }; // concurrent duplicate delivery
      }
      throw e;
    }
  }

  /** Everything happens in ONE database transaction: event record, order, payment, ledger, wallet. */
  private async applyVerifiedPayment(event: MockPaymentEvent): Promise<WebhookOutcome> {
    const payment = await this.prisma.paymentOrder.findUnique({ where: { providerRef: event.providerRef } });
    if (!payment) {
      await this.recordEvent(PROVIDER, event, true, 'UNKNOWN_PAYMENT');
      throw new NotFoundException('Unknown payment reference.');
    }

    return this.prisma.$transaction(async (tx) => {
      // Lock the order so two simultaneous callbacks cannot both fulfil it.
      await tx.$queryRaw`SELECT id FROM buy_orders WHERE id = ${payment.buyOrderId} FOR UPDATE`;
      const order = await tx.buyOrder.findUniqueOrThrow({ where: { id: payment.buyOrderId }, include: { payment: true } });
      const current = order.payment!;
      const now = new Date();

      const finish = async (outcome: WebhookOutcome): Promise<WebhookOutcome> => {
        await tx.paymentWebhookEvent.create({
          data: {
            provider: PROVIDER,
            eventId: event.eventId,
            providerRef: event.providerRef,
            signatureValid: true,
            outcome,
            payload: event as unknown as Prisma.InputJsonValue,
          },
        });
        return outcome;
      };

      if (current.status !== 'PENDING') return finish('IGNORED_NOT_PENDING');
      if (event.amountPaisa !== current.amountPaisa.toString()) return finish('AMOUNT_MISMATCH');

      if (event.status === 'FAILED') {
        await tx.paymentOrder.update({ where: { id: current.id }, data: { status: 'FAILED' } });
        await tx.buyOrder.update({ where: { id: order.id }, data: { status: 'FAILED' } });
        return finish('PAYMENT_FAILED');
      }

      // Customer paid, but too late: the locked price has expired. No gold is allocated; flag for refund.
      if (order.expiresAt <= now) {
        await tx.paymentOrder.update({ where: { id: current.id }, data: { status: 'SUCCEEDED', paidAt: now } });
        await tx.buyOrder.update({ where: { id: order.id }, data: { status: 'REFUND_REQUIRED' } });
        this.logger.warn(`Order ${order.id} paid after expiry: refund required.`);
        return finish('REFUND_REQUIRED');
      }

      await this.fulfilBuy(tx, order, current.id, now);
      return finish('FULFILLED');
    });
  }

  private async fulfilBuy(
    tx: Tx,
    order: { id: string; userId: string; goldUnits: bigint; totalPaisa: bigint; feePaisa: bigint; goldValuePaisa: bigint; pricePerGramUnits: bigint },
    paymentId: string,
    now: Date,
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM gold_wallets WHERE "userId" = ${order.userId} FOR UPDATE`;
    const journalId = await this.ledger.postBuy(tx, {
      orderId: order.id,
      userId: order.userId,
      totalPaisa: order.totalPaisa,
      feePaisa: order.feePaisa,
      goldValuePaisa: order.goldValuePaisa,
      goldUnits: order.goldUnits,
    });
    const goldAcquisitionPaisa = order.totalPaisa - order.feePaisa;
    await tx.goldWallet.update({
      where: { userId: order.userId },
      data: {
        availableUnits: { increment: order.goldUnits },
        costBasisPaisa: { increment: goldAcquisitionPaisa },
        feesBasisPaisa: { increment: order.feePaisa },
      },
    });
    await tx.goldTransaction.create({
      data: {
        userId: order.userId,
        type: 'BUY',
        goldUnits: order.goldUnits,
        nprPaisa: order.totalPaisa,
        feePaisa: order.feePaisa,
        pricePerGramUnits: order.pricePerGramUnits,
        buyOrderId: order.id,
        journalId,
      },
    });
    await tx.paymentOrder.update({ where: { id: paymentId }, data: { status: 'SUCCEEDED', paidAt: now } });
    await tx.buyOrder.update({ where: { id: order.id }, data: { status: 'COMPLETED', completedAt: now, journalId } });
  }

  private async recordEvent(provider: string, e: MockPaymentEvent, signatureValid: boolean, outcome: string): Promise<void> {
    try {
      await this.prisma.paymentWebhookEvent.create({
        data: {
          provider,
          eventId: signatureValid ? e.eventId : `${e.eventId}#rejected-${Date.now()}`,
          providerRef: e.providerRef,
          signatureValid,
          outcome,
          payload: e as unknown as Prisma.InputJsonValue,
        },
      });
    } catch {
      /* never let audit recording mask the real error */
    }
  }
}
