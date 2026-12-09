/**
 * Phone numbers are stored in one canonical form (E.164, e.g. +9779812345678) so the same number
 * typed in different ways can never create two accounts.
 *
 * Accepted: Nepal mobile "98XXXXXXXX" / "97XXXXXXXX", "9779XXXXXXXXX", "+9779XXXXXXXXX",
 * "009779XXXXXXXXX", with spaces or dashes; and any international number written with a leading "+".
 */
export function normalizePhone(input: string): string | null {
  const cleaned = input.trim().replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(cleaned)) return null;

  if (cleaned.startsWith('+')) {
    return /^\+[1-9]\d{7,14}$/.test(cleaned) ? cleaned : null;
  }
  if (cleaned.startsWith('00')) {
    const rest = cleaned.slice(2);
    return /^[1-9]\d{7,14}$/.test(rest) ? `+${rest}` : null;
  }
  if (/^977\d{10}$/.test(cleaned)) return /^9779[78]\d{8}$/.test(cleaned) ? `+${cleaned}` : null;
  if (/^9[78]\d{8}$/.test(cleaned)) return `+977${cleaned}`;
  return null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type Identifier = { type: 'email'; value: string } | { type: 'phone'; value: string };

/** Decides whether a login/OTP identifier is an email or a phone number, and normalises it. */
export function classifyIdentifier(input: string): Identifier | null {
  const trimmed = input.trim();
  if (trimmed.includes('@')) {
    return EMAIL_RE.test(trimmed) ? { type: 'email', value: trimmed.toLowerCase() } : null;
  }
  const phone = normalizePhone(trimmed);
  return phone ? { type: 'phone', value: phone } : null;
}
