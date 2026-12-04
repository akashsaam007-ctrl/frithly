import { afterEach, expect, it, vi } from 'vitest';

const transports: any[] = [];
vi.mock('nodemailer', () => ({ default: { createTransport: (o: unknown) => { transports.push(o); return { sendMail: async () => ({ messageId: '<m1@gmail>' }) }; } } }));
afterEach(() => vi.unstubAllGlobals());

it('a Google mailbox sends through Gmail with a fresh sign-in token, never a password', async () => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  const { encrypt } = await import('@frithly/core');
  const { sendMail } = await import('./mail');
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push(`${url} ${String(init.body)}`);
    return new Response(JSON.stringify({ access_token: 'ya29.fresh' }), { status: 200 });
  });
  const mb = { id: 'm', email: 'ava@acme.test', fromName: 'Ava', provider: 'google' as const, config: {}, secretEnc: encrypt('1//refresh'), imapCursor: null, lastPolledAt: null };
  const sent = await sendMail(mb, { to: 'x@y.test', subject: 'hi', text: 'hello' });
  expect(sent.messageId).toBe('<m1@gmail>');
  expect(calls[0]).toMatch(/oauth2\.googleapis\.com\/token .*grant_type=refresh_token.*refresh_token=1%2F%2Frefresh/);
  expect(transports[0]).toMatchObject({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { type: 'OAuth2', user: 'ava@acme.test', accessToken: 'ya29.fresh' } });
});

it('a revoked Google sign-in fails clearly', async () => {
  const { encrypt } = await import('@frithly/core');
  const { sendMail } = await import('./mail');
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), { status: 400 }));
  const mb = { id: 'm', email: 'ava@acme.test', fromName: null, provider: 'google' as const, config: {}, secretEnc: encrypt('r'), imapCursor: null, lastPolledAt: null };
  await expect(sendMail(mb, { to: 'x@y.test', subject: 'hi', text: 'x' })).rejects.toThrow(/revoked/);
});

it('Frithly sign-in with Google accepts only an email Google has verified', async () => {
  const { googleLoginEmail } = await import('./integrations');
  const answer = (verified: boolean) => vi.stubGlobal('fetch', async (url: string) =>
    new Response(JSON.stringify(String(url).includes('token') ? { access_token: 'a' } : { email: 'Ava@Acme.test', email_verified: verified, name: 'Ava Stone' }), { status: 200 }));
  answer(true);
  expect(await googleLoginEmail('code', 'https://x/cb')).toEqual({ email: 'ava@acme.test', name: 'Ava Stone' });
  answer(false);
  await expect(googleLoginEmail('code', 'https://x/cb')).rejects.toThrow(/not verified/);
});
