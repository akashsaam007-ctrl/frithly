/**
 * Sending-domain setup: what SPF, DKIM and DMARC should look like for the mailbox's provider,
 * what's wrong with what's there now, and the exact record to add. Pure: DNS facts in, plan out.
 */
import { mailHostFromMx } from './mailhosts';

export interface DnsFacts { domain: string; mx: string[]; root: string[]; dmarc: string[]; dkim: string[]; ns: string[] }
export interface DnsHealth { spf: boolean; dkim: boolean; dmarc: boolean; at: string }
export interface RecordFix { type: 'TXT' | 'CNAME'; host: string; value: string | null }
export interface DnsItem { key: 'spf' | 'dkim' | 'dmarc'; label: string; ok: boolean; problem: string | null; fix: RecordFix[]; steps: string[] }

/** DKIM selectors we look for: Google, Microsoft, Zoho and common SMTP hosts. */
export const DKIM_SELECTORS = ['google', 'selector1', 'selector2', 'zmail', 'default', 's1', 'k1', 'dkim', 'mail'];

/** The SPF include each provider publishes. shortcut: list of the hosts mailHostFromMx knows; others are asked of the provider. */
const SPF_INCLUDE: Record<string, string> = {
  google: '_spf.google.com', microsoft: 'spf.protection.outlook.com', godaddy: 'secureserver.net',
  hostinger: '_spf.mail.hostinger.com', namecheap: 'spf.privateemail.com', fastmail: 'spf.messagingengine.com',
};
const spfInclude = (key: string | undefined, mx: string[]) => {
  if (key === 'zoho') { const tld = mx.map((m) => m.match(/zoho\.([a-z.]+)$/)?.[1]).find(Boolean) ?? 'com'; return `zohomail.${tld === 'com' ? 'com' : tld}`; }
  return key ? SPF_INCLUDE[key] : undefined;
};

/** One SPF record from several (or from one missing the provider): every mechanism kept once, the provider added, one "all" at the end. */
export function mergeSpf(records: string[], include?: string): string {
  const terms: string[] = [];
  let all = '~all';
  for (const r of records) for (const t of r.trim().split(/\s+/).slice(1)) {
    if (/^[-~?+]?all$/i.test(t)) { if (!/^\+?all$/i.test(t) && all === '~all') all = t.toLowerCase(); continue; }
    if (!terms.some((x) => x.toLowerCase() === t.toLowerCase())) terms.push(t);
  }
  if (include && !terms.some((t) => t.toLowerCase() === `include:${include}`)) terms.push(`include:${include}`);
  return ['v=spf1', ...terms, all].join(' ');
}

const DKIM_STEPS: Record<string, string[]> = {
  google: [
    'Open admin.google.com → Apps → Google Workspace → Gmail → Authenticate email.',
    'Pick your domain, click Generate new record (2048-bit, prefix “google”).',
    'Add the TXT record it shows at google._domainkey on your DNS host.',
    'Back in Google Admin, click Start authentication (it can take up to 48 hours to accept it).',
  ],
  microsoft: [
    'Open security.microsoft.com → Email & collaboration → Policies & rules → Threat policies → Email authentication settings → DKIM.',
    'Pick your domain. Microsoft shows two CNAME records, for selector1._domainkey and selector2._domainkey.',
    'Add both CNAMEs on your DNS host exactly as shown.',
    'Back in Microsoft, turn on “Sign messages for this domain with DKIM signatures”.',
  ],
  zoho: [
    'Open mailadmin.zoho.com → Domains → your domain → Email configuration → DKIM.',
    'Click Add, enter a selector (for example “zmail”) and generate the key.',
    'Add the TXT record it shows on your DNS host, then click Verify in Zoho.',
  ],
};
const DKIM_HOST: Record<string, RecordFix[]> = {
  google: [{ type: 'TXT', host: 'google._domainkey', value: null }],
  microsoft: [{ type: 'CNAME', host: 'selector1._domainkey', value: null }, { type: 'CNAME', host: 'selector2._domainkey', value: null }],
  zoho: [{ type: 'TXT', host: 'zmail._domainkey', value: null }],
};

export function sendingDnsPlan(f: DnsFacts, mailbox: string): DnsItem[] {
  const host = mailHostFromMx(f.mx);
  const name = host?.name ?? 'your email provider';
  const include = spfInclude(host?.key, f.mx);
  const items: DnsItem[] = [];

  /* SPF: exactly one record, naming the provider, never +all. */
  const spf = f.root.filter((t) => /^v=spf1\b/i.test(t.trim()));
  const fixSpf = (problem: string): DnsItem => ({
    key: 'spf', label: 'SPF', ok: false, problem,
    fix: include || spf.length ? [{ type: 'TXT', host: '@', value: mergeSpf(spf, include) }] : [],
    steps: [
      spf.length ? 'Edit the existing TXT record that starts with v=spf1 (delete any second one) so it reads exactly as below.' : 'Add a TXT record at @ (the domain itself) with the value below.',
      ...(include ? [] : [`Ask ${name} which “include:” to add for sending, then add it before the “all” at the end.`]),
    ],
  });
  if (!spf.length) items.push(fixSpf(`No SPF record. Receivers can’t tell ${name} is allowed to send for ${f.domain}.`));
  else if (spf.length > 1) items.push(fixSpf(`${spf.length} SPF records. Receivers treat that as none at all; they must be merged into one.`));
  else if (/(^|\s)\+?all\b/i.test(spf[0]!.replace(/[-~?]all/i, ''))) items.push(fixSpf('SPF ends in +all, which lets anyone send as you. Use ~all.'));
  else if (include && !spf[0]!.toLowerCase().includes(`include:${include}`)) items.push(fixSpf(`SPF doesn’t include ${name}, so mail you send through it can fail SPF.`));
  else items.push({ key: 'spf', label: 'SPF', ok: true, problem: null, fix: [], steps: [] });

  /* DKIM: the provider's signing key is published. */
  if (f.dkim.length) items.push({ key: 'dkim', label: 'DKIM', ok: true, problem: null, fix: [], steps: [] });
  else items.push({
    key: 'dkim', label: 'DKIM', ok: false, problem: `DKIM isn’t on. ${name === 'your email provider' ? 'Your provider' : name} has to create the key; you then publish it.`,
    fix: (host && DKIM_HOST[host.key]) ?? [],
    steps: (host && DKIM_STEPS[host.key]) ?? [`In ${name}’s admin settings, find DKIM (sometimes “email authentication”) and turn it on.`, 'Add the record it gives you on your DNS host, then confirm in the provider.'],
  });

  /* DMARC: one record at _dmarc. Start at p=none to watch reports, tighten later. */
  const dm = f.dmarc.filter((t) => /^v=DMARC1\b/i.test(t.trim()));
  const value = `v=DMARC1; p=none; rua=mailto:${mailbox}`;
  if (dm.length === 1) items.push({ key: 'dmarc', label: 'DMARC', ok: true, problem: null, fix: [], steps: [] });
  else items.push({
    key: 'dmarc', label: 'DMARC', ok: false,
    problem: dm.length ? `${dm.length} DMARC records; receivers ignore all of them. Keep one.` : 'No DMARC record. Gmail, Yahoo and Outlook expect one from anyone sending cold email.',
    fix: [{ type: 'TXT', host: '_dmarc', value }],
    steps: [
      dm.length ? 'Delete the extra records at _dmarc so only one is left, reading as below.' : 'Add a TXT record at _dmarc with the value below.',
      'p=none only asks for reports and changes nothing about delivery. After a few clean weeks you can change it to p=quarantine.',
    ],
  });
  return items;
}

export const healthOf = (items: DnsItem[]): DnsHealth => ({
  spf: !!items.find((i) => i.key === 'spf')?.ok, dkim: !!items.find((i) => i.key === 'dkim')?.ok, dmarc: !!items.find((i) => i.key === 'dmarc')?.ok, at: new Date().toISOString(),
});

/** Where the domain's DNS is managed, from its nameservers, with the page to add records. */
const DNS_HOSTS: [RegExp, string, string][] = [
  [/\.ns\.cloudflare\.com$/, 'Cloudflare', 'https://dash.cloudflare.com'],
  [/\.domaincontrol\.com$/, 'GoDaddy', 'https://dcc.godaddy.com/control/portfolio'],
  [/\.registrar-servers\.com$/, 'Namecheap', 'https://ap.www.namecheap.com/domains/list'],
  [/\.awsdns-/, 'Amazon Route 53', 'https://console.aws.amazon.com/route53/v2/hostedzones'],
  [/\.vercel-dns\.com$/, 'Vercel', 'https://vercel.com/dashboard/domains'],
  [/\.(dns-parking\.com|hostinger\.com)$/, 'Hostinger', 'https://hpanel.hostinger.com/domains'],
  [/\.wixdns\.net$/, 'Wix', 'https://manage.wix.com/account/domains'],
  [/\.digitalocean\.com$/, 'DigitalOcean', 'https://cloud.digitalocean.com/networking/domains'],
  [/\.(googledomains\.com|squarespacedns\.com)$/, 'Squarespace Domains', 'https://account.squarespace.com/domains'],
  [/\.(zoho\.com|zoho\.in|zoho\.eu)$/, 'Zoho', 'https://mailadmin.zoho.com'],
  [/\.(bluehost\.com|hostgator\.com)$/, 'Bluehost / HostGator', 'https://my.bluehost.com'],
];
export function dnsHostFromNs(ns: string[]): { name: string; url: string } | null {
  for (const n of ns.map((x) => x.toLowerCase().replace(/\.$/, ''))) for (const [re, name, url] of DNS_HOSTS) if (re.test(n)) return { name, url };
  return null;
}
