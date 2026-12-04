import { describe, expect, it } from 'vitest';
import { base32, checkPassword, hashPassword, totp, totpStep } from './crypto';

describe('admin sign-in crypto', () => {
  it('matches the RFC 6238 test vector', () => {
    const secret = base32(Buffer.from('12345678901234567890'));
    expect(totp(secret, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(totp(secret, Math.floor(1111111109 / 30), 8)).toBe('07081804');
  });
  it('accepts the current and neighbouring step only', () => {
    const secret = base32(Buffer.from('abcdefghij0123456789')), now = 1_700_000_000_000, s = Math.floor(now / 30_000);
    expect(totpStep(secret, totp(secret, s), now)).toBe(s);
    expect(totpStep(secret, totp(secret, s - 1), now)).toBe(s - 1);
    expect(totpStep(secret, totp(secret, s - 3), now)).toBeNull();
    expect(totpStep(secret, '12345', now)).toBeNull();
  });
  it('checks passwords', () => {
    const h = hashPassword('correct horse');
    expect(checkPassword('correct horse', h)).toBe(true);
    expect(checkPassword('wrong', h)).toBe(false);
    expect(checkPassword('x', 'garbage')).toBe(false);
  });
});
