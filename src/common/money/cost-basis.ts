/**
 * Cost basis that leaves the wallet when `unitsOut` of `totalOwnedUnits` leave.
 * Proportional, rounded down; when everything leaves, the whole basis leaves (no dust left behind).
 */
export function costBasisOut(costBasisPaisa: bigint, unitsOut: bigint, totalOwnedUnits: bigint): bigint {
  if (costBasisPaisa < 0n || unitsOut < 0n || totalOwnedUnits < 0n) throw new RangeError('Negative value.');
  if (totalOwnedUnits === 0n) return 0n;
  if (unitsOut >= totalOwnedUnits) return costBasisPaisa;
  return (costBasisPaisa * unitsOut) / totalOwnedUnits;
}
