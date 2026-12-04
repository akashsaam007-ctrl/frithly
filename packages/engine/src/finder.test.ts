import net from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findWorkEmail } from './finder';
import { providerOrder, resetProviderState, type Provider, type ProviderResult } from './providers';

function smtp(valid: string[], catchAll = false) {
  return net.createServer((s) => {
    s.write('220 mx ESMTP\r\n'); let b = '';
    s.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\r\n')) >= 0) { const l = b.slice(0, i); b = b.slice(i + 2);
      if (/^EHLO/i.test(l)) s.write('250 OK\r\n'); else if (/^MAIL/i.test(l)) s.write('250 OK\r\n');
      else if (/^RCPT/i.test(l)) { const a = l.match(/<(.+)>/)![1]; s.write(catchAll || valid.includes(a) ? '250 OK\r\n' : '550 5.1.1 User unknown\r\n'); }
      else if (/^QUIT/i.test(l)) { s.write('221 bye\r\n'); s.end(); } } });
    s.on('error', () => {});
  });
}
const servers: Record<string, { srv: net.Server; port: number }> = {};
beforeAll(async () => {
  const defs: Record<string, net.Server> = { strong: smtp(['dana.ruiz@halden.com']), weak: smtp(['dana@halden.com']), all: smtp([], true), none: smtp([]) };
  for (const [k, srv] of Object.entries(defs)) { await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); servers[k] = { srv, port: (srv.address() as net.AddressInfo).port }; }
});
afterAll(() => Object.values(servers).forEach((s) => s.srv.close()));
beforeEach(() => resetProviderState());
const at = (k: string) => ({ host: '127.0.0.1', port: servers[k].port, delayMs: 0 });

/** Fake provider that answers from a script and records calls. */
function fake(name: string, answer: Partial<ProviderResult>): Provider & { calls: number } {
  const p = { name, calls: 0, enabled: () => true, find: async () => { p.calls++; return { provider: name, email: null, status: 'none', ...answer } as ProviderResult; } };
  return p;
}

describe('findWorkEmail', () => {
  it('stops at our checker when it confirms a full-name address; no paid call', async () => {
    const icy = fake('icypeas', { email: 'x@halden.com', status: 'valid' });
    const r = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: at('strong'), providers: [icy] });
    expect(r).toMatchObject({ email: 'dana.ruiz@halden.com', status: 'valid', confidence: 'high', source: 'smtp', pattern: '{f}.{l}' });
    expect(r.learned.pattern).toBe('{f}.{l}');
    expect(icy.calls).toBe(0);
  });

  it('asks a provider on a catch-all domain and trusts a verified full-name answer', async () => {
    const icy = fake('icypeas', { email: 'dana.ruiz@halden.com', status: 'valid' });
    const lm = fake('leadmagic', { email: 'dana.ruiz@halden.com', status: 'valid' });
    const r = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: at('all'), providers: [icy, lm] });
    expect(r).toMatchObject({ email: 'dana.ruiz@halden.com', status: 'valid', confidence: 'high', source: 'icypeas' });
    expect(r.learned.catchAll).toBe(true);
    expect(lm.calls).toBe(0); // stopped at the first confident answer
  });

  it('ignores a provider address the mail server rejected, and tries the next', async () => {
    const icy = fake('icypeas', { email: 'dana@halden.com', status: 'valid' });
    const lm = fake('leadmagic', { email: 'd.ruiz.ops@halden.com', status: 'valid' });
    const r = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: { ...at('none'), max: 30 }, providers: [icy, lm] });
    expect(r.email).toBe('d.ruiz.ops@halden.com');
    expect(r.confidence).toBe('medium'); // a format we don't generate: the provider saw it somewhere
    expect(r.trail.join(' ')).toMatch(/mail server says no such mailbox/);
  });

  it('a first-name hit at a bigger company is low until a provider agrees', async () => {
    const lone = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: at('weak'), providers: [], companySize: '201-1000' });
    expect(lone).toMatchObject({ email: 'dana@halden.com', confidence: 'low' });
    const icy = fake('icypeas', { email: 'dana@halden.com', status: 'valid' });
    const agreed = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: at('weak'), providers: [icy], companySize: '201-1000' });
    expect(agreed).toMatchObject({ email: 'dana@halden.com', confidence: 'high', source: 'icypeas' });
  });

  it('skips failing providers without counting them, and caps paid tries', async () => {
    const broken = fake('icypeas', { status: 'error', detail: 'out of credits' });
    const a = fake('leadmagic', { email: null, status: 'none' });
    const b = fake('prospeo', { email: 'dana.ruiz@halden.com', status: 'valid' });
    const c = fake('extra', { email: 'dana.ruiz@halden.com', status: 'valid' });
    const r = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: at('all'), providers: [broken, a, b, c], maxPaid: 2 });
    expect(r.source).toBe('prospeo');
    expect(r.paidTries).toBe(2);
    expect(c.calls).toBe(0);
  });

  it('tries a demoted provider last', async () => {
    const icy = fake('icypeas', { email: 'dana.ruiz@halden.com', status: 'valid' });
    const lm = fake('leadmagic', { email: 'dana.ruiz@halden.com', status: 'valid' });
    const r = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: at('all'), providers: [icy, lm], demoted: ['icypeas'] });
    expect(r.source).toBe('leadmagic');
    expect(icy.calls).toBe(0);
  });

  it('guesses on a catch-all domain only as low, or medium when colleagues confirmed the format', async () => {
    const cold = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: at('all'), providers: [] });
    expect(cold).toMatchObject({ email: 'dana.ruiz@halden.com', status: 'catch_all', confidence: 'low', source: 'pattern' });
    const known = await findWorkEmail('Dana Ruiz', 'halden.com', { cache: { catchAll: true, pattern: '{fi}{l}' }, providers: [] });
    expect(known).toMatchObject({ email: 'druiz@halden.com', confidence: 'medium' });
  });

  it('says not found when every combination is rejected and providers find nothing', async () => {
    const icy = fake('icypeas', { email: null, status: 'none' });
    const r = await findWorkEmail('Dana Ruiz', 'halden.com', { checker: at('none'), providers: [icy] });
    expect(r).toMatchObject({ email: null, status: 'invalid', confidence: null });
  });

  it('pauses a provider after repeated failures', async () => {
    process.env.ICYPEAS_API_KEY = 'k';
    process.env.ICYPEAS_API_URL = 'http://127.0.0.1:1'; // nothing listens: every call fails
    const { icypeas } = await import('./providers');
    await icypeas.find({ first: 'a', last: 'b', full: 'a b', domain: 'x.com' });
    expect(providerOrder('icypeas').map((p) => p.name)).toEqual(['icypeas']);
    await icypeas.find({ first: 'a', last: 'b', full: 'a b', domain: 'x.com' });
    expect(providerOrder('icypeas')).toHaveLength(0);
    delete process.env.ICYPEAS_API_KEY; delete process.env.ICYPEAS_API_URL;
  });
});
