import { describe, expect, it, vi } from 'vitest';

const facts = vi.fn();
vi.mock('./dns', () => ({ sendingDnsFacts: (...a: unknown[]) => facts(...a) }));
const { checkSendingDomain } = await import('./senddomain');

describe('checkSendingDomain', () => {
  it('a DNS hiccup is "unknown", never "records missing"', async () => {
    facts.mockResolvedValueOnce({ domain: 'acme.com', mx: [], root: [], dmarc: [], dkim: [], ns: [] });
    expect(await checkSendingDomain('jo@acme.com')).toBeNull();
  });
  it('a resolver slower than the limit is "unknown" too', async () => {
    facts.mockImplementationOnce(() => new Promise(() => undefined));
    expect(await checkSendingDomain('jo@acme.com', 20)).toBeNull();
  });
  it('a readable domain gives the plan, the health and where its DNS lives', async () => {
    facts.mockResolvedValueOnce({ domain: 'acme.com', mx: ['aspmx.l.google.com'], root: ['v=spf1 include:_spf.google.com ~all'], dmarc: [], dkim: ['google'], ns: ['amy.ns.cloudflare.com'] });
    expect(await checkSendingDomain('jo@acme.com')).toMatchObject({ spf: true, dkim: true, dmarc: false, host: { name: 'Cloudflare' } });
  });
});
