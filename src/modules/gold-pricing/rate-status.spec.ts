import { evaluateRate, nepalDateKey } from './rate-status';

describe('nepalDateKey', () => {
  it('uses Nepal time, not UTC (UTC 19:00 is already the next day in Nepal)', () => {
    expect(nepalDateKey(new Date('2026-11-18T19:00:00Z'))).toBe('2026-11-19');
    expect(nepalDateKey(new Date('2026-11-18T17:00:00Z'))).toBe('2026-11-18');
  });
});

describe('evaluateRate', () => {
  const now = new Date('2026-11-19T06:00:00Z'); // 11:45 Nepal time

  it('is tradable and not carried forward when published today', () => {
    const s = evaluateRate({ effectiveFrom: new Date('2026-11-19T04:30:00Z') }, now, 72, false);
    expect(s.tradable).toBe(true);
    expect(s.carriedForward).toBe(false);
  });

  it('carries yesterday\'s rate forward with a notice but still allows trading', () => {
    const s = evaluateRate({ effectiveFrom: new Date('2026-11-18T05:00:00Z') }, now, 72, false);
    expect(s.tradable).toBe(true);
    expect(s.carriedForward).toBe(true);
  });

  it('pauses trading when the rate is older than the limit', () => {
    const s = evaluateRate({ effectiveFrom: new Date('2026-11-15T05:00:00Z') }, now, 72, false);
    expect(s.tradable).toBe(false);
    expect(s.blockedReason).toBe('RATE_TOO_OLD');
  });

  it('honours the emergency pause switch and the no-rate case', () => {
    expect(evaluateRate({ effectiveFrom: new Date('2026-11-19T04:30:00Z') }, now, 72, true).blockedReason).toBe('TRADING_PAUSED');
    expect(evaluateRate(null, now, 72, false).blockedReason).toBe('NO_RATE');
  });
});
