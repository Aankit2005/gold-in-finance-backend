import { hmacSha256Hex, safeEqual } from '../../common/utils/crypto.util';

export interface MockPaymentEvent {
  eventId: string;
  providerRef: string;
  status: 'SUCCEEDED' | 'FAILED';
  amountPaisa: string;
}

/** Canonical string that is signed. Any change to any field invalidates the signature. */
export function canonicalMockEvent(e: MockPaymentEvent): string {
  return [e.eventId, e.providerRef, e.status, e.amountPaisa].join('|');
}

export function signMockEvent(secret: string, e: MockPaymentEvent): string {
  return hmacSha256Hex(secret, canonicalMockEvent(e));
}

export function verifyMockEvent(secret: string, e: MockPaymentEvent, signature: string | undefined): boolean {
  if (!signature) return false;
  return safeEqual(signMockEvent(secret, e), signature);
}
