/** Integer division helpers for non-negative BigInts, with explicit rounding. */

function assertArgs(a: bigint, b: bigint): void {
  if (a < 0n) throw new RangeError('Dividend must be non-negative');
  if (b <= 0n) throw new RangeError('Divisor must be positive');
}

/** Round toward zero (down). Used for gold quantities allocated to customers. */
export function floorDiv(a: bigint, b: bigint): bigint {
  assertArgs(a, b);
  return a / b;
}

/** Round up. Used for fees and for amounts a customer pays. */
export function ceilDiv(a: bigint, b: bigint): bigint {
  assertArgs(a, b);
  return (a + b - 1n) / b;
}

/** Round half up. Used only for deriving reference prices. */
export function roundHalfUpDiv(a: bigint, b: bigint): bigint {
  assertArgs(a, b);
  return (2n * a + b) / (2n * b);
}
