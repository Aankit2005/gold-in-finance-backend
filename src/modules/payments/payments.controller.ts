import { Body, Controller, Headers, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import { IsIn } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../../common/decorators/auth.decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { MockWebhookDto } from './dto/mock-webhook.dto';
import { MockPaymentEvent, signMockEvent } from './mock-signature';
import { PaymentsService } from './payments.service';

class SimulateDto {
  @IsIn(['SUCCEEDED', 'FAILED'])
  outcome: 'SUCCEEDED' | 'FAILED';
}

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Provider -> server callback. Authenticated by signature, not by login. */
  @Public()
  @HttpCode(200)
  @Post('payments/mock/webhook')
  webhook(@Body() body: MockWebhookDto, @Headers('x-signature') signature?: string) {
    return this.payments.handleMockWebhook(body, signature);
  }

  /**
   * DEMO ONLY: plays the role of the payment provider for the logged-in customer's own order.
   * It signs a genuine event and sends it through the SAME verified path as a real webhook.
   */
  @ApiBearerAuth()
  @HttpCode(200)
  @Post('demo/payments/:providerRef/simulate')
  async simulate(@CurrentUser() user: AuthUser, @Param('providerRef') providerRef: string, @Body() dto: SimulateDto) {
    if (this.config.get('APP_MODE') !== 'DEMO') throw new NotFoundException();
    const payment = await this.prisma.paymentOrder.findUnique({ where: { providerRef }, include: { buyOrder: true } });
    if (!payment || payment.buyOrder.userId !== user.sub) throw new NotFoundException('Payment not found.');

    const event: MockPaymentEvent = {
      eventId: `sim_${randomUUID()}`,
      providerRef,
      status: dto.outcome,
      amountPaisa: payment.amountPaisa.toString(),
    };
    const signature = signMockEvent(this.config.getOrThrow<string>('MOCK_PAYMENT_WEBHOOK_SECRET'), event);
    return { demo: true, ...(await this.payments.handleMockWebhook(event, signature)) };
  }
}
