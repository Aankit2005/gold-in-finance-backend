import { LedgerLine, assertBalanced } from './ledger-validation';

const line = (
  accountId: string,
  currency: 'NPR' | 'GOLD',
  direction: 'DEBIT' | 'CREDIT',
  amount: bigint,
): LedgerLine => ({ accountId, currency, direction, amount });

function fails(lines: LedgerLine[]): boolean {
  try {
    assertBalanced(lines);
    return false;
  } catch {
    return true;
  }
}

describe('assertBalanced', () => {
  it('accepts the blueprint purchase: NPR 20, fee 1, gold 0.000253333333 g', () => {
    expect(
      fails([
        line('clearing', 'NPR', 'DEBIT', 2000n),
        line('fee', 'NPR', 'CREDIT', 100n),
        line('supplier', 'NPR', 'CREDIT', 1900n),
        line('reserve', 'GOLD', 'DEBIT', 253_333_333n),
        line('customer', 'GOLD', 'CREDIT', 253_333_333n),
      ]),
    ).toBe(false);
  });

  it('rejects unbalanced NPR even if gold balances', () => {
    expect(
      fails([
        line('clearing', 'NPR', 'DEBIT', 2000n),
        line('fee', 'NPR', 'CREDIT', 100n),
        line('supplier', 'NPR', 'CREDIT', 1899n),
        line('reserve', 'GOLD', 'DEBIT', 5n),
        line('customer', 'GOLD', 'CREDIT', 5n),
      ]),
    ).toBe(true);
  });

  it('rejects unbalanced gold even if NPR balances', () => {
    expect(
      fails([
        line('a', 'NPR', 'DEBIT', 10n),
        line('b', 'NPR', 'CREDIT', 10n),
        line('reserve', 'GOLD', 'DEBIT', 5n),
        line('customer', 'GOLD', 'CREDIT', 6n),
      ]),
    ).toBe(true);
  });

  it('rejects zero, negative, single-line and one-sided journals', () => {
    expect(fails([line('a', 'NPR', 'DEBIT', 0n), line('b', 'NPR', 'CREDIT', 0n)])).toBe(true);
    expect(fails([line('a', 'NPR', 'DEBIT', -5n), line('b', 'NPR', 'CREDIT', -5n)])).toBe(true);
    expect(fails([line('a', 'NPR', 'DEBIT', 5n)])).toBe(true);
    expect(fails([line('a', 'NPR', 'DEBIT', 5n), line('b', 'NPR', 'DEBIT', 5n)])).toBe(true);
  });

  it('accepts a payout journal', () => {
    expect(fails([line('payable', 'NPR', 'DEBIT', 500n), line('clearing', 'NPR', 'CREDIT', 500n)])).toBe(false);
  });
});
