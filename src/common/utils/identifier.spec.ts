import { classifyIdentifier, normalizePhone } from './identifier';

describe('normalizePhone', () => {
  it('turns every common way of typing the same Nepal number into one form', () => {
    for (const v of ['9812345678', '98 1234 5678', '98-1234-5678', '9779812345678', '+9779812345678', '009779812345678', ' +977 981-234-5678 ']) {
      expect(normalizePhone(v)).toBe('+9779812345678');
    }
    expect(normalizePhone('9712345678')).toBe('+9779712345678');
  });

  it('accepts other international numbers only with a leading +', () => {
    expect(normalizePhone('+14155552671')).toBe('+14155552671');
    expect(normalizePhone('14155552671')).toBe(null);
  });

  it('rejects garbage, short numbers and non-mobile Nepal numbers', () => {
    for (const v of ['', 'abc', '12345', '981234567', '98123456789', '+0123456789', '8812345678', '977881234567', '98a1234567']) {
      expect(normalizePhone(v)).toBe(null);
    }
  });
});

describe('classifyIdentifier', () => {
  it('recognises and normalises emails', () => {
    expect(classifyIdentifier('  Ram@Example.COM ')).toEqual({ type: 'email', value: 'ram@example.com' });
  });
  it('recognises and normalises phones', () => {
    expect(classifyIdentifier('98 1234 5678')).toEqual({ type: 'phone', value: '+9779812345678' });
  });
  it('rejects invalid input', () => {
    expect(classifyIdentifier('not an id')).toBe(null);
    expect(classifyIdentifier('a@b')).toBe(null);
    expect(classifyIdentifier('')).toBe(null);
  });
});
