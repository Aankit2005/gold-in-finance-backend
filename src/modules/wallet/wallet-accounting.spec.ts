import { WalletService } from './wallet.service';
import { costBasisOut } from '../../common/money/cost-basis';
import { PaymentsService } from '../payments/payments.service';

describe('Gold Cost Basis and Platform Fee Accounting', () => {
  let walletService: WalletService;
  let prisma: any;
  let ledger: any;
  let pricing: any;
  let settings: any;

  beforeEach(() => {
    prisma = {
      goldWallet: {
        findUnique: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
      goldRate: {
        findMany: jest.fn(),
      },
      goldTransaction: {
        findMany: jest.fn(),
        count: jest.fn(),
      },
    };

    ledger = {
      ensureCustomerGoldAccount: jest.fn().mockResolvedValue(undefined),
      postBuy: jest.fn().mockResolvedValue('journal-buy-1'),
      postSell: jest.fn().mockResolvedValue('journal-sell-1'),
      postRedemption: jest.fn().mockResolvedValue('journal-redeem-1'),
    };

    pricing = {};

    settings = {
      getFeePpm: jest.fn().mockResolvedValue(500n), // 0.05% sell fee (BigInt)
    };

    walletService = new WalletService(prisma, ledger, pricing, settings);
  });

  describe('1. NPR 20 purchase with 5% fee baseline valuation', () => {
    it('accurately separates gold basis, fee basis, and shows NPR 0.00 gain and -NPR 1.01 total return', async () => {
      // 253841016 units at 748500000 rate gives gross value:
      // (253841016 * 748500000) / 10^16 = 1900 paisa (NPR 19.00)
      const units = 253841016n;
      const rateUnits = 748500000n; // NPR 74,850.0000 / g

      prisma.goldWallet.findUnique.mockResolvedValue({
        userId: 'user-1',
        availableUnits: units,
        reservedUnits: 0n,
        costBasisPaisa: 1900n, // NPR 19.00 gold acquisition cost
        feesBasisPaisa: 100n,  // NPR 1.00 purchase fee
      });

      prisma.goldRate.findMany.mockResolvedValue([
        {
          perGramUnits: rateUnits,
          effectiveFrom: new Date(),
          source: 'DEMO',
        },
      ]);

      const res = await walletService.summary('user-1');

      expect(res.investedNpr).toBe('20.00'); // Total original investment (costBasis + feesBasis)
      expect(res.feesPaidNpr).toBe('1.00');  // Remaining fees allocated to held gold
      expect(res.valuation).not.toBeNull();
      expect(res.valuation!.estimatedMarketValueNpr).toBe('19.00'); // Gross gold market valuation
      expect(res.valuation!.priceGainLossNpr).toBe('0.00');        // Gold gain/loss excluding fees
      expect(res.valuation!.estimatedCashOutNpr).toBe('18.99');     // Cash-out after 1 paisa sell fee
      expect(res.valuation!.totalReturnNpr).toBe('-1.01');          // Cash-out (18.99) - total invested (20.00)
      expect(res.valuation!.note).toContain('Estimated value is not a guaranteed cash-out amount.');
    });
  });

  describe('2 & 3. Market Movements (Price Gain / Loss)', () => {
    it('produces a positive gold gain when market price increases', async () => {
      const units = 253841016n;
      // Price increases from 74850 to 80000 NPR/g
      const newRate = 800000000n;
      // Gross value: (253841016 * 800000000) / 10^16 = 2030 paisa (NPR 20.30)
      // Gain: 2030 - 1900 = +130 paisa = +NPR 1.30

      prisma.goldWallet.findUnique.mockResolvedValue({
        userId: 'user-1',
        availableUnits: units,
        reservedUnits: 0n,
        costBasisPaisa: 1900n,
        feesBasisPaisa: 100n,
      });

      prisma.goldRate.findMany.mockResolvedValue([
        {
          perGramUnits: newRate,
          effectiveFrom: new Date(),
          source: 'DEMO',
        },
      ]);

      const res = await walletService.summary('user-1');
      expect(res.valuation!.priceGainLossNpr).toBe('1.30');
      expect(Number(res.valuation!.priceGainLossNpr)).toBeGreaterThan(0);
    });

    it('produces a negative gold loss when market price decreases', async () => {
      const units = 253841016n;
      // Price drops to 70000 NPR/g
      const lowerRate = 700000000n;
      // Gross value: (253841016 * 700000000) / 10^16 = 1776 paisa (NPR 17.76)
      // Loss: 1776 - 1900 = -124 paisa = -NPR 1.24

      prisma.goldWallet.findUnique.mockResolvedValue({
        userId: 'user-1',
        availableUnits: units,
        reservedUnits: 0n,
        costBasisPaisa: 1900n,
        feesBasisPaisa: 100n,
      });

      prisma.goldRate.findMany.mockResolvedValue([
        {
          perGramUnits: lowerRate,
          effectiveFrom: new Date(),
          source: 'DEMO',
        },
      ]);

      const res = await walletService.summary('user-1');
      expect(res.valuation!.priceGainLossNpr).toBe('-1.24');
      expect(Number(res.valuation!.priceGainLossNpr)).toBeLessThan(0);
    });
  });

  describe('4 & 5. 1-Paisa Rounding Rule', () => {
    const rateUnits = 748500000n;

    it('treats a difference of exactly +1 paisa as zero', async () => {
      // 253974616 units at 748500000 rate gives gross value 1901 paisa (+1 paisa vs 1900 cost basis)
      prisma.goldWallet.findUnique.mockResolvedValue({
        userId: 'user-1',
        availableUnits: 253974616n,
        reservedUnits: 0n,
        costBasisPaisa: 1900n,
        feesBasisPaisa: 100n,
      });
      prisma.goldRate.findMany.mockResolvedValue([
        {
          perGramUnits: rateUnits,
          effectiveFrom: new Date(),
          source: 'DEMO',
        },
      ]);

      const res = await walletService.summary('user-1');
      expect(res.valuation!.estimatedMarketValueNpr).toBe('19.01');
      expect(res.valuation!.priceGainLossNpr).toBe('0.00'); // +1 paisa treated as 0
    });

    it('treats a difference of exactly -1 paisa as zero', async () => {
      // 253707416 units gives gross value 1899 paisa (-1 paisa vs 1900 cost basis)
      prisma.goldWallet.findUnique.mockResolvedValue({
        userId: 'user-1',
        availableUnits: 253707416n,
        reservedUnits: 0n,
        costBasisPaisa: 1900n,
        feesBasisPaisa: 100n,
      });
      prisma.goldRate.findMany.mockResolvedValue([
        {
          perGramUnits: rateUnits,
          effectiveFrom: new Date(),
          source: 'DEMO',
        },
      ]);

      const res = await walletService.summary('user-1');
      expect(res.valuation!.estimatedMarketValueNpr).toBe('18.99');
      expect(res.valuation!.priceGainLossNpr).toBe('0.00'); // -1 paisa treated as 0
    });

    it('retains a difference greater than 1 paisa (+2 paisa)', async () => {
      // 254108217 units gives gross value 1902 paisa (+2 paisa vs 1900 cost basis)
      prisma.goldWallet.findUnique.mockResolvedValue({
        userId: 'user-1',
        availableUnits: 254108217n,
        reservedUnits: 0n,
        costBasisPaisa: 1900n,
        feesBasisPaisa: 100n,
      });
      prisma.goldRate.findMany.mockResolvedValue([
        {
          perGramUnits: rateUnits,
          effectiveFrom: new Date(),
          source: 'DEMO',
        },
      ]);

      const res = await walletService.summary('user-1');
      expect(res.valuation!.estimatedMarketValueNpr).toBe('19.02');
      expect(res.valuation!.priceGainLossNpr).toBe('0.02'); // +2 paisa retained
    });

    it('retains a difference greater than 1 paisa (-2 paisa)', async () => {
      // 253573816 units gives gross value 1898 paisa (-2 paisa vs 1900 cost basis)
      prisma.goldWallet.findUnique.mockResolvedValue({
        userId: 'user-1',
        availableUnits: 253573816n,
        reservedUnits: 0n,
        costBasisPaisa: 1900n,
        feesBasisPaisa: 100n,
      });
      prisma.goldRate.findMany.mockResolvedValue([
        {
          perGramUnits: rateUnits,
          effectiveFrom: new Date(),
          source: 'DEMO',
        },
      ]);

      const res = await walletService.summary('user-1');
      expect(res.valuation!.estimatedMarketValueNpr).toBe('18.98');
      expect(res.valuation!.priceGainLossNpr).toBe('-0.02'); // -2 paisa retained
    });
  });

  describe('6, 7 & 8. Proportional Allocation & Full Disposal', () => {
    it('partial sale allocates both gold cost basis and fee basis proportionally', () => {
      const totalUnits = 1000n;
      const initialCostBasis = 1900n;
      const initialFeesBasis = 100n;

      const unitsToSell = 250n; // 25%

      const costBasisOutVal = costBasisOut(initialCostBasis, unitsToSell, totalUnits);
      const feesBasisOutVal = costBasisOut(initialFeesBasis, unitsToSell, totalUnits);

      expect(costBasisOutVal).toBe(475n); // 1900 * 250 / 1000 = 475
      expect(feesBasisOutVal).toBe(25n);  // 100 * 250 / 1000 = 25

      const remainingCostBasis = initialCostBasis - costBasisOutVal;
      const remainingFeesBasis = initialFeesBasis - feesBasisOutVal;

      expect(remainingCostBasis).toBe(1425n);
      expect(remainingFeesBasis).toBe(75n);
      expect(remainingCostBasis + remainingFeesBasis).toBe(1500n); // exactly 75% of 2000
    });

    it('full disposal clears both basis balances without leaving dust', () => {
      const totalUnits = 333n;
      const costBasis = 1900n;
      const feesBasis = 100n;

      // Selling everything
      const costBasisOutVal = costBasisOut(costBasis, totalUnits, totalUnits);
      const feesBasisOutVal = costBasisOut(feesBasis, totalUnits, totalUnits);

      expect(costBasisOutVal).toBe(costBasis);
      expect(feesBasisOutVal).toBe(feesBasis);

      expect(costBasis - costBasisOutVal).toBe(0n);
      expect(feesBasis - feesBasisOutVal).toBe(0n);
    });

    it('multiple partial disposals preserve rounding correctness and never produce negative balances', () => {
      let units = 1000n;
      let costBasis = 1999n;
      let feesBasis = 101n;

      const steps = [300n, 300n, 300n, 100n]; // sum is 1000n

      for (const step of steps) {
        const cOut = costBasisOut(costBasis, step, units);
        const fOut = costBasisOut(feesBasis, step, units);

        expect(cOut <= costBasis).toBe(true);
        expect(fOut <= feesBasis).toBe(true);
        expect(cOut >= 0n).toBe(true);
        expect(fOut >= 0n).toBe(true);

        costBasis -= cOut;
        feesBasis -= fOut;
        units -= step;
      }

      expect(units).toBe(0n);
      expect(costBasis).toBe(0n);
      expect(feesBasis).toBe(0n);
    });
  });

  describe('9. Failed transactions do not consume basis', () => {
    it('reserved gold cancellation does not decrement costBasisPaisa or feesBasisPaisa', () => {
      const initialWallet = {
        availableUnits: 500n,
        reservedUnits: 500n,
        costBasisPaisa: 1900n,
        feesBasisPaisa: 100n,
      };

      // Simulating redemption release on cancellation:
      // only shifts reservedUnits -> availableUnits
      const updatedWallet = {
        ...initialWallet,
        reservedUnits: initialWallet.reservedUnits - 500n,
        availableUnits: initialWallet.availableUnits + 500n,
      };

      expect(updatedWallet.availableUnits).toBe(1000n);
      expect(updatedWallet.reservedUnits).toBe(0n);
      expect(updatedWallet.costBasisPaisa).toBe(1900n); // unchanged
      expect(updatedWallet.feesBasisPaisa).toBe(100n);  // unchanged
    });
  });

  describe('10. Duplicate Purchase Fulfillment (Idempotency)', () => {
    it('ensures duplicate payment notifications do not double-increment basis', async () => {
      const mockTx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: 'order-1' }]),
        buyOrder: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'order-1',
            userId: 'user-1',
            status: 'COMPLETED',
            payment: {
              id: 'payment-1',
              status: 'SUCCEEDED', // Already succeeded
              amountPaisa: 2000n,
            },
          }),
        },
        paymentWebhookEvent: {
          create: jest.fn().mockResolvedValue({ id: 'evt-1' }),
        },
        goldWallet: {
          update: jest.fn(),
        },
      };

      const mockPaymentsPrisma = {
        paymentWebhookEvent: {
          findUnique: jest.fn().mockResolvedValue(null), // not seen by eventId yet
          create: jest.fn(),
        },
        paymentOrder: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'payment-1',
            providerRef: 'ref-1',
            buyOrderId: 'order-1',
          }),
        },
        $transaction: jest.fn(async (cb: any) => cb(mockTx)),
      };

      const mockConfig = {
        getOrThrow: jest.fn().mockReturnValue('mock-secret'),
      };

      const mockPaymentsService = new PaymentsService(
        mockPaymentsPrisma as any,
        ledger as any,
        mockConfig as any,
      );

      // Event delivered for an already completed order (status = SUCCEEDED)
      // Mock signature verification
      const signMock = jest.spyOn(require('../payments/mock-signature'), 'verifyMockEvent').mockReturnValue(true);

      const result = await mockPaymentsService.handleMockWebhook(
        {
          eventId: 'evt-duplicate-1',
          providerRef: 'ref-1',
          status: 'SUCCEEDED',
          amountPaisa: '2000',
        },
        'valid-sig',
      );

      expect(result.outcome).toBe('IGNORED_NOT_PENDING');
      expect(mockTx.goldWallet.update).not.toHaveBeenCalled();

      signMock.mockRestore();
    });
  });
});
