import { MockPaymentEvent, signMockEvent, verifyMockEvent } from './mock-signature';

const secret = 'test-secret-at-least-16-chars';
const event: MockPaymentEvent = { eventId: 'evt_1', providerRef: 'mock_abc', status: 'SUCCEEDED', amountPaisa: '2000' };

describe('mock payment webhook signature', () => {
  it('accepts a correctly signed event', () => {
    expect(verifyMockEvent(secret, event, signMockEvent(secret, event))).toBe(true);
  });

  it('rejects a tampered amount, status, reference or event id', () => {
    const sig = signMockEvent(secret, event);
    expect(verifyMockEvent(secret, { ...event, amountPaisa: '1' }, sig)).toBe(false);
    expect(verifyMockEvent(secret, { ...event, status: 'FAILED' }, sig)).toBe(false);
    expect(verifyMockEvent(secret, { ...event, providerRef: 'mock_other' }, sig)).toBe(false);
    expect(verifyMockEvent(secret, { ...event, eventId: 'evt_2' }, sig)).toBe(false);
  });

  it('rejects wrong secret, missing and malformed signatures', () => {
    const sig = signMockEvent(secret, event);
    expect(verifyMockEvent('another-secret-16-chars!', event, sig)).toBe(false);
    expect(verifyMockEvent(secret, event, undefined)).toBe(false);
    expect(verifyMockEvent(secret, event, 'abc')).toBe(false);
  });
});
