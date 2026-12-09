import { costBasisOut } from './cost-basis';
import { trimDecimal } from './decimal-string';

describe('costBasisOut', () => {
  it('is proportional and rounds down', () => {
    expect(costBasisOut(1000n, 1n, 3n)).toBe(333n);
    expect(costBasisOut(2000n, 1n, 2n)).toBe(1000n);
  });
  it('removes the entire basis when everything leaves', () => {
    expect(costBasisOut(1999n, 5n, 5n)).toBe(1999n);
    expect(costBasisOut(1999n, 9n, 5n)).toBe(1999n);
  });
  it('handles empty wallets and zero basis', () => {
    expect(costBasisOut(0n, 3n, 10n)).toBe(0n);
    expect(costBasisOut(500n, 0n, 10n)).toBe(0n);
    expect(costBasisOut(500n, 1n, 0n)).toBe(0n);
  });
  it('never removes more than the basis', () => {
    for (let out = 0n; out <= 20n; out++) expect(costBasisOut(777n, out, 20n) <= 777n).toBe(true);
  });
});

describe('trimDecimal', () => {
  it('strips trailing zeros for messages', () => {
    expect(trimDecimal('5.000000000000')).toBe('5');
    expect(trimDecimal('0.250000')).toBe('0.25');
    expect(trimDecimal('12')).toBe('12');
    expect(trimDecimal('10.100')).toBe('10.1');
  });
});
