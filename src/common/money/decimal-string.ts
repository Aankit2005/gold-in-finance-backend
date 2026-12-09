import { DomainError } from './errors';
import { PPM, RATE_PERCENT_SCALE } from './constants';

const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

/**
 * Strictly parse a user-supplied decimal STRING into scaled integer units.
 * Rejects: JS numbers, negatives, exponents, blanks, more decimals than `scale`.
 */
export function parseScaled(input: unknown, scale: number, field = 'Amount'): bigint {
  if (typeof input !== 'string') {
    throw new DomainError('INVALID_AMOUNT', `${field} must be sent as a decimal string.`);
  }
  const match = DECIMAL_RE.exec(input.trim());
  if (!match) {
    throw new DomainError('INVALID_AMOUNT', `${field} is not a valid positive number.`);
  }
  const [, whole, fraction = ''] = match;
  if (fraction.length > scale) {
    throw new DomainError('INVALID_AMOUNT', `${field} supports at most ${scale} decimal places.`);
  }
  return BigInt(whole + fraction.padEnd(scale, '0'));
}

/** Parse a fee percentage like "5" or "2.5" into parts-per-million. Must be < 100%. */
export function parseRatePercent(input: string): bigint {
  let ppm: bigint;
  try {
    ppm = parseScaled(input, RATE_PERCENT_SCALE, 'Fee rate');
  } catch {
    throw new DomainError('INVALID_FEE_RATE', 'Fee rate must be a percentage like "5" or "2.5".');
  }
  if (ppm >= PPM) {
    throw new DomainError('INVALID_FEE_RATE', 'Fee rate must be below 100%.');
  }
  return ppm;
}

/** Exact decimal string for scaled units. formatScaled(1900n, 2) === "19.00". */
export function formatScaled(units: bigint, scale: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  const out = scale > 0 ? `${whole}.${fraction}` : whole;
  return negative ? `-${out}` : out;
}

/** Format fee PPM as exact percent string without floating-point (e.g. 50_000n -> "5", 25_000n -> "2.5"). */
export function formatFeePercent(ppm: bigint): string {
  return trimDecimal(formatScaled(ppm, RATE_PERCENT_SCALE));
}

/** Indian digit grouping: 1000000 -> "10,00,000". */
export function groupIndian(whole: string): string {
  if (whole.length <= 3) return whole;
  const lastThree = whole.slice(-3);
  let rest = whole.slice(0, -3);
  const parts: string[] = [];
  while (rest.length > 2) {
    parts.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest) parts.unshift(rest);
  return `${parts.join(',')},${lastThree}`;
}

/** For messages: 2000n paisa -> "20", 1000000_00n -> "10,00,000", 2050n -> "20.50". */
export function formatNprPlain(paisa: bigint): string {
  const [whole, fraction] = formatScaled(paisa, 2).split('.');
  return fraction === '00' ? groupIndian(whole) : `${groupIndian(whole)}.${fraction}`;
}

/** "5.000000000000" -> "5" ; "0.250000" -> "0.25". For friendly messages. */
export function trimDecimal(value: string): string {
  if (!value.includes('.')) return value;
  return value.replace(/0+$/, '').replace(/\.$/, '');
}
