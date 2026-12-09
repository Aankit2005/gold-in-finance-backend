export type RateBlockReason = 'NO_RATE' | 'RATE_TOO_OLD' | 'TRADING_PAUSED';

export interface RateStatus {
  /** True when the latest rate was NOT published today (Nepal time). A notice must be shown. */
  carriedForward: boolean;
  ageHours: number;
  tradable: boolean;
  blockedReason?: RateBlockReason;
}

/** Calendar date in Nepal time (Asia/Kathmandu, UTC+05:45), as YYYY-MM-DD. */
export function nepalDateKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Decides whether trading is allowed on the latest published rate.
 * Policy (agreed): carry the last rate forward with a notice; but pause trading when the
 * rate is older than `maxAgeHours` (configurable) or when the emergency switch is on.
 */
export function evaluateRate(
  rate: { effectiveFrom: Date } | null,
  now: Date,
  maxAgeHours: number,
  paused: boolean,
): RateStatus {
  if (!rate) {
    return { carriedForward: false, ageHours: 0, tradable: false, blockedReason: 'NO_RATE' };
  }
  const ageHours = Math.max(0, (now.getTime() - rate.effectiveFrom.getTime()) / 3_600_000);
  const carriedForward = nepalDateKey(rate.effectiveFrom) !== nepalDateKey(now);
  if (paused) return { carriedForward, ageHours, tradable: false, blockedReason: 'TRADING_PAUSED' };
  if (ageHours > maxAgeHours) return { carriedForward, ageHours, tradable: false, blockedReason: 'RATE_TOO_OLD' };
  return { carriedForward, ageHours, tradable: true };
}
