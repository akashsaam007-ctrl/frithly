import { describe, expect, it } from 'vitest';
import { normalizePhone } from './phone';

describe('normalizePhone', () => {
  it('keeps numbers that carry a real country code', () => {
    expect(normalizePhone('+1 (415) 555-0100')?.e164).toBe('+14155550100');
    expect(normalizePhone('0044 20 7946 0958')?.e164).toBe('+442079460958');
    expect(normalizePhone(12077523358)?.e164).toBe('+12077523358'); // LeadMagic sends bare digits
    expect(normalizePhone('+91 98765 43210')).toMatchObject({ cc: '91', display: '+91 9876543210' });
  });
  it('adds the company country to a national number', () => {
    expect(normalizePhone('020 7946 0958', 'United Kingdom')?.e164).toBe('+442079460958');
    expect(normalizePhone('(415) 555-0100', 'USA')?.e164).toBe('+14155550100');
    expect(normalizePhone('98765 43210', 'India')?.e164).toBe('+919876543210');
  });
  it('rejects what it can’t place', () => {
    expect(normalizePhone('+44 12345')).toBeNull(); // known code, wrong length
    expect(normalizePhone('5550100')).toBeNull(); // too short, no country
    expect(normalizePhone('4155550100')).toBeNull(); // no code and no country to read it by
    expect(normalizePhone('')).toBeNull();
  });
});

describe('normalizePhone, countries outside the old list', () => {
  it('checks any country by its real number ranges', () => {
    expect(normalizePhone('+234 803 123 4567')?.cc).toBe('234'); // Nigeria
    expect(normalizePhone('0812-3456-789', 'Indonesia')?.e164).toBe('+628123456789');
    expect(normalizePhone('+254 712 345678')?.cc).toBe('254'); // Kenya
    expect(normalizePhone('+999 12345678')).toBeNull(); // no such code
    expect(normalizePhone('+1 011 555 0100')).toBeNull(); // US area codes can't start with 0
  });
});
