export type LedgerCurrencyCode = 'NPR' | 'GOLD';
export type LedgerDirectionCode = 'DEBIT' | 'CREDIT';

export interface LedgerLine {
  accountId: string;
  currency: LedgerCurrencyCode;
  direction: LedgerDirectionCode;
  amount: bigint;
}

/**
 * Pure rule check, run BEFORE anything is written. (The database re-checks at COMMIT.)
 *  - at least two lines
 *  - every amount is a positive integer
 *  - for each currency used: total debits === total credits, and both sides exist
 */
export function assertBalanced(lines: LedgerLine[]): void {
  if (lines.length < 2) throw new Error('A journal needs at least two lines.');
  const totals = new Map<LedgerCurrencyCode, { debit: bigint; credit: bigint }>();
  for (const line of lines) {
    if (typeof line.amount !== 'bigint' || line.amount <= 0n) {
      throw new Error('Every ledger line must have a positive integer amount.');
    }
    const t = totals.get(line.currency) ?? { debit: 0n, credit: 0n };
    if (line.direction === 'DEBIT') t.debit += line.amount;
    else t.credit += line.amount;
    totals.set(line.currency, t);
  }
  for (const [currency, t] of totals) {
    if (t.debit === 0n || t.credit === 0n) {
      throw new Error(`Journal is one-sided in ${currency}.`);
    }
    if (t.debit !== t.credit) {
      throw new Error(`Journal is unbalanced in ${currency}: debits ${t.debit} vs credits ${t.credit}.`);
    }
  }
}
