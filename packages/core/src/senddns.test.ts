import { describe, expect, it } from 'vitest';
import { dnsHostFromNs, healthOf, mailboxCap, mergeSpf, sendingDnsPlan } from './index';

const base = { domain: 'acme.com', mx: ['aspmx.l.google.com'], root: [] as string[], dmarc: [] as string[], dkim: [] as string[], ns: ['amy.ns.cloudflare.com'] };
const item = (p: ReturnType<typeof sendingDnsPlan>, k: string) => p.find((i) => i.key === k)!;

describe('sending domain setup', () => {
  it('writes the exact records for a Google domain with nothing set up', () => {
    const p = sendingDnsPlan(base, 'jo@acme.com');
    expect(item(p, 'spf').fix).toEqual([{ type: 'TXT', host: '@', value: 'v=spf1 include:_spf.google.com ~all' }]);
    expect(item(p, 'dkim').fix).toEqual([{ type: 'TXT', host: 'google._domainkey', value: null }]);
    expect(item(p, 'dkim').steps[0]).toContain('admin.google.com');
    expect(item(p, 'dmarc').fix[0]).toEqual({ type: 'TXT', host: '_dmarc', value: 'v=DMARC1; p=none; rua=mailto:jo@acme.com' });
    expect(healthOf(p)).toMatchObject({ spf: false, dkim: false, dmarc: false });
    expect(dnsHostFromNs(base.ns)?.name).toBe('Cloudflare');
  });

  it('merges two SPF records and adds the missing provider, keeping the strictest all', () => {
    expect(mergeSpf(['v=spf1 include:mailgun.org -all', 'v=spf1 include:mailgun.org include:sendgrid.net ~all'], '_spf.google.com'))
      .toBe('v=spf1 include:mailgun.org include:sendgrid.net include:_spf.google.com -all');
    const two = sendingDnsPlan({ ...base, root: ['v=spf1 include:_spf.google.com ~all', 'v=spf1 include:sendgrid.net ~all'] }, 'jo@acme.com');
    expect(item(two, 'spf').problem).toMatch(/2 SPF records/);
    const missing = sendingDnsPlan({ ...base, root: ['v=spf1 include:sendgrid.net ~all'] }, 'jo@acme.com');
    expect(item(missing, 'spf').fix[0]!.value).toBe('v=spf1 include:sendgrid.net include:_spf.google.com ~all');
    expect(item(sendingDnsPlan({ ...base, root: ['v=spf1 include:_spf.google.com +all'] }, 'jo@acme.com'), 'spf').problem).toMatch(/\+all/);
  });

  it('all set up is all ok; Microsoft DKIM is two CNAMEs', () => {
    const ok = sendingDnsPlan({ ...base, root: ['v=spf1 include:_spf.google.com ~all'], dkim: ['google'], dmarc: ['v=DMARC1; p=none'] }, 'jo@acme.com');
    expect(ok.every((i) => i.ok)).toBe(true);
    const ms = sendingDnsPlan({ ...base, mx: ['acme-com.mail.protection.outlook.com'] }, 'jo@acme.com');
    expect(item(ms, 'dkim').fix.map((f) => `${f.type} ${f.host}`)).toEqual(['CNAME selector1._domainkey', 'CNAME selector2._domainkey']);
  });

  it('warm-up holds at 20 until the domain is set up, and stops with neither SPF nor DKIM', () => {
    const all = { spf: true, dkim: true, dmarc: true };
    expect(mailboxCap(21, 40, all)).toBe(40);
    expect(mailboxCap(21, 40, { ...all, dmarc: false })).toBe(20);
    expect(mailboxCap(1, 40, { ...all, dmarc: false })).toBe(10);
    expect(mailboxCap(21, 40, { spf: false, dkim: false, dmarc: true })).toBe(0);
    expect(mailboxCap(21, 40, null)).toBe(40);
  });
});
