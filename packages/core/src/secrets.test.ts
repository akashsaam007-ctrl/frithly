import { beforeAll, describe, expect, it } from 'vitest';

describe('keys from the admin app', () => {
  beforeAll(() => { process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64'); });
  it('a stored key wins, removing it falls back to the server value, unlisted names are ignored', async () => {
    const { applySecrets, tail4 } = await import('./secrets');
    const { encrypt } = await import('./crypto');
    const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: 'from-server', DATABASE_URL: 'postgres://real' };
    expect(applySecrets([{ name: 'ANTHROPIC_API_KEY', valueEnc: encrypt('from-admin') }, { name: 'DATABASE_URL', valueEnc: encrypt('postgres://evil') }, { name: 'PADDLE_API_KEY', valueEnc: encrypt('pdl_live_x') }], env)).toBe(2);
    expect(env.ANTHROPIC_API_KEY).toBe('from-admin');
    expect(env.PADDLE_API_KEY).toBe('pdl_live_x');
    expect(env.DATABASE_URL).toBe('postgres://real');
    applySecrets([], env);
    expect(env.ANTHROPIC_API_KEY).toBe('from-server');
    expect(env.PADDLE_API_KEY).toBeUndefined();
    expect(tail4('sk-ant-123456789')).toBe('…6789');
  });
});

describe('disposable emails', () => {
  it('refuses throwaway inboxes and their subdomains only', async () => {
    const { isDisposable } = await import('./disposable');
    expect(isDisposable('a@mailinator.com')).toBe(true);
    expect(isDisposable('a@x.yopmail.com')).toBe(true);
    expect(isDisposable('ann@acme.com')).toBe(false);
    expect(isDisposable('ann@notmailinator.com')).toBe(false);
  });
});
