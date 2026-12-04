import { inflateRawSync, constants as zc } from 'node:zlib';
import * as cheerio from 'cheerio';
import { NOT_NEWS } from '@frithly/core/scoring';
import { get, getBytes, getJson } from './http';
import type { IcpBrief } from './ai';

/**
 * Finding new companies without anyone uploading a list. Free sources first:
 * market-wide trigger news, the open Y Combinator directory and Clearbit's name-to-domain lookup.
 * Paid sources (TheirStack) live in scanners/discover.ts and plug in when a key is set.
 */

/* ---------- One company, one record ---------- */

/** Lower-case host without www, protocol, path or port. Returns '' for things that aren't domains. */
export function normDomain(raw: string) {
  const d = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\d?\./, '').split(/[/?#:]/)[0];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : '';
}

/** Where the domain really lives (acme.io → acme.com after redirects), so aliases collapse into one company. */
export async function canonicalDomain(domain: string) {
  const r = await get(`https://${domain}/`);
  const to = r?.url ? normDomain(r.url) : '';
  return { domain: to || domain, ok: !!r && r.status < 400, html: r?.text ?? '' };
}

/** "Acme, Inc." and "ACME Corp" are the same name. */
export const normName = (n: string) =>
  n.toLowerCase().replace(/&/g, ' and ').replace(/\b(inc|llc|ltd|limited|corp|corporation|co|company|group|holdings|plc|gmbh|pvt|private|the)\b\.?/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/* ---------- Market-wide trigger news ---------- */

export interface Headline { title: string; url: string; at: Date; source: string }

/** Google News search across all companies (not scoped to one), Bing News when Google answers nothing. */
const newsCache = new Map<string, { at: number; items: Headline[] }>();

export async function searchNews(query: string, days = 30): Promise<Headline[]> {
  // The same trigger search for several customers within 6 hours is asked once.
  const key = `${query}|${days}`;
  const hit = newsCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3_600_000) return hit.items;
  const items = await searchNewsFresh(query, days);
  if (items.length) newsCache.set(key, { at: Date.now(), items });
  if (newsCache.size > 500) newsCache.delete(newsCache.keys().next().value!);
  return items;
}

async function searchNewsFresh(query: string, days: number): Promise<Headline[]> {
  const q = encodeURIComponent(query);
  let r = await get(`https://news.google.com/rss/search?q=${q}+when:${days}d&hl=en-US&gl=US&ceid=US:en`, { skipRobots: true });
  if (!r || r.status >= 400 || !r.text.includes('<rss')) r = await get(`https://www.bing.com/news/search?q=${q}&format=rss`, { skipRobots: true });
  if (!r || !r.text.includes('<rss')) return [];
  const since = Date.now() - days * 86_400_000;
  const $ = cheerio.load(r.text, { xml: true });
  return $('item').map((_, el) => ({
    title: $(el).find('title').text().replace(/\s+-\s+[^-]+$/, '').trim(),
    url: $(el).find('link').text(),
    at: new Date($(el).find('pubDate').text()),
    source: $(el).find('source').text(),
  })).get().filter((h) => h.at.getTime() >= since && !NOT_NEWS.test(h.title));
}

const VERBS = /\s+(appoints|names|hires|taps|welcomes|promotes|announces|acquires|to acquire|completes|closes|raises|secures|lands|selects|chooses|implements|deploys|launches|unveils|introduces|opens|expands|breaks ground|partners|signs|moves|relocates|adds|invests|debuts|goes live)\b/i;

/** Without AI: the company is the capitalised phrase before the first action verb ("Acme Corp appoints…"). */
export function headlineSubject(title: string): string | null {
  const m = title.match(VERBS);
  if (!m || m.index === undefined || m.index < 2) return null;
  const head = title.slice(0, m.index).replace(/^(report|exclusive|breaking|update)\s*:\s*/i, '').trim();
  const words = head.split(/\s+/);
  if (words.length > 6 || !/^[A-Z0-9]/.test(head)) return null;
  if (/^(the|a|an|how|why|what|when|this|these|local|new|former|us|uk|india|state|city|county)\b/i.test(head)) return null;
  if (words.filter((w) => /^[A-Z0-9&]/.test(w)).length < Math.ceil(words.length * 0.6)) return null;
  return head.replace(/[’']s$/, '');
}

/* ---------- Name → domain ---------- */

/** Words a company adds or drops from its name without becoming another company. */
const GENERIC = new Set(['and', 'industries', 'industry', 'technologies', 'technology', 'tech', 'systems', 'solutions', 'services', 'international', 'global', 'usa', 'us', 'america', 'americas', 'enterprises', 'partners', 'labs', 'software', 'ai', 'hq', 'supply', 'supplies', 'products', 'manufacturing', 'distribution']);

/** "AFC Industries" = "AFC"; "Infinitum" ≠ "Infinitum SciTech" (an extra word that names something else). */
export function sameCompanyName(a: string, b: string) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a.split(' '), b.split(' ')] : [b.split(' '), a.split(' ')];
  if (short.join(' ') !== long.slice(0, short.length).join(' ')) return false;
  return long.slice(short.length).every((w) => GENERIC.has(w));
}

/**
 * Clearbit's free autocomplete. Accepts a result only when its name matches the one we asked for,
 * so "Lonestar Electric Supply" never resolves to a casino.
 */
export async function resolveDomain(name: string, countries: string[] = []): Promise<{ domain: string; name: string } | null> {
  const d = await getJson<{ name: string; domain: string }[]>(`https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(name)}`);
  const want = normName(name);
  if (!want) return null;
  const hits = (d ?? []).filter((c) => c.domain && sameCompanyName(want, normName(c.name ?? ''))).map((c) => ({ domain: normDomain(c.domain), name: c.name })).filter((c) => c.domain);
  // Same name, several companies: prefer a domain from the ICP's countries (or a generic one), never a foreign ccTLD.
  // Clearbit lists the best-known match first; only push foreign ccTLDs behind it.
  const rank = (domain: string) => { const c = tldCountry(domain); return c === null || countries.includes(c) ? 0 : 1; };
  return hits.sort((a, b) => rank(a.domain) - rank(b.domain))[0] ?? null;
}

/* ---------- Trigger searches when there's no AI ---------- */

const TEMPLATES: [string, string][] = [
  ['New finance leader', '{ind} (appoints OR names OR hires) ("Chief Financial Officer" OR CFO OR "VP Finance")'],
  ['New operations leader', '{ind} (appoints OR names) ("Chief Operating Officer" OR COO OR "VP of Operations")'],
  ['Acquisition', '{ind} company acquires'],
  ['Funding round', '{ind} raises ("Series A" OR "Series B" OR seed) million'],
  ['New facility or expansion', '{ind} ("opens new" OR expands OR "new facility" OR "new headquarters")'],
  ['System change', '{ind} (selects OR implements OR "goes live") (NetSuite OR Salesforce OR SAP OR ERP OR CRM)'],
  ['Launch', '{ind} (launches OR unveils) new platform'],
  ['New sales leader', '{ind} (appoints OR names) ("Chief Revenue Officer" OR "VP of Sales" OR "Head of Sales")'],
];

export function defaultTriggers(icp: IcpBrief): { label: string; query: string }[] {
  const ind = icp.industries.length ? `(${icp.industries.slice(0, 3).map((i) => `"${i}"`).join(' OR ')})` : 'company';
  return TEMPLATES.map(([label, q]) => ({ label, query: q.replace('{ind}', ind) }));
}

/* ---------- Fit without AI ---------- */

const COUNTRY_HINTS: Record<string, RegExp> = {
  'United States': /\b(usa|united states|u\.s\.|[A-Z][a-z]+,\s(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b|\(\d{3}\)\s?\d{3}-\d{4})/,
  India: /\b(india|bengaluru|bangalore|mumbai|delhi|gurugram|gurgaon|hyderabad|chennai|pune|noida|\+91)\b/i,
  'United Kingdom': /\b(united kingdom|london|manchester|\buk\b|\+44)\b/i,
  Europe: /\b(germany|france|netherlands|spain|italy|sweden|denmark|ireland|berlin|paris|amsterdam|\+49|\+33|\+31)\b/i,
  'Middle East': /\b(uae|dubai|abu dhabi|saudi|riyadh|qatar|doha|\+971|\+966)\b/i,
  Singapore: /\bsingapore|\+65\b/i,
  Australia: /\b(australia|sydney|melbourne|brisbane|\+61)\b/i,
};
const TLD_COUNTRY: Record<string, string> = { in: 'India', uk: 'United Kingdom', au: 'Australia', sg: 'Singapore', ae: 'Middle East', de: 'Europe', fr: 'Europe', nl: 'Europe' };
const INDUSTRY_WORDS: Record<string, RegExp> = {
  SaaS: /\b(saas|software|platform|cloud|app)\b/i,
  Fintech: /\b(payments?|banking|lending|fintech|card|invoice|treasury)\b/i,
  'Developer tools': /\b(developers?|api|sdk|devops|ci\/cd|open source)\b/i,
  Security: /\b(security|threat|compliance|soc 2|identity|zero trust)\b/i,
  Logistics: /\b(logistics|freight|shipping|warehouse|fulfil+ment|supply chain|distribution|distributor)\b/i,
  Healthtech: /\b(health|patients?|clinic|medical|care)\b/i,
  Retail: /\b(shop|store|retail|brand|collection|ecommerce|e-commerce)\b/i,
  Manufacturing: /\b(manufactur\w*|fabricat\w*|machining|industrial|production|plant|oem)\b/i,
  Agencies: /\b(agency|clients|campaigns|creative|marketing services)\b/i,
  Data: /\b(data|analytics|warehouse|pipeline|bi\b|insights)\b/i,
};
const NOT_A_BUYER = /\b(staffing (agency|firm|company|services|solutions)|recruit(ing|ment) (agency|firm)|university|school district|county of|city of|department of|ministry of)\b/i;
/** Investors announce acquisitions, but the company they bought is the buyer, not them. */
const INVESTOR = /\b(private equity|venture capital|capital management|investment firm|asset management|growth equity|we invest in|portfolio companies)\b/i;

/** Generic endings say nothing about country; any other two-letter ending is that country's. */
const GENERIC_TLD = new Set(['com', 'net', 'org', 'io', 'ai', 'co', 'app', 'dev', 'tech', 'xyz', 'me', 'tv', 'ly', 'so', 'gg', 'sh', 'us', 'biz', 'info', 'inc', 'cloud', 'software', 'solutions', 'global', 'group', 'world']);
export function tldCountry(domain: string): string | null {
  const tld = domain.split('.').pop() ?? '';
  if (tld === 'us') return 'United States';
  if (TLD_COUNTRY[tld]) return TLD_COUNTRY[tld];
  return GENERIC_TLD.has(tld) || tld.length !== 2 ? null : `Other (.${tld})`;
}

/** The country the site points to most (addresses, phone codes, city names), not the first one it mentions. */
export function countryOf(domain: string, text: string): string | null {
  const byTld = tldCountry(domain);
  if (byTld) return byTld;
  const scores = Object.entries(COUNTRY_HINTS).map(([c, re]) => [c, (text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) ?? []).length] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!scores.length) return null;
  if (scores.length > 1 && scores[0][1] === scores[1][1]) return null;
  return scores[0][0];
}

/* ---------- Size without paid data: the public top-sites ranking ---------- */

let tranco: { at: number; rank: Map<string, number> } | null = null;

/** Popularity rank of a domain in the Tranco top 1M (null = not in the top 50k). Very popular sites are almost always large companies. */
export async function siteRank(domain: string): Promise<number | null> {
  if (!tranco || Date.now() - tranco.at > 7 * 86_400_000) {
    try {
      const buf = await getBytes('https://tranco-list.eu/top-1m.csv.zip');
      if (!buf) throw new Error('download failed');
      if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip');
      const start = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
      const csv = inflateRawSync(buf.subarray(start), { finishFlush: zc.Z_SYNC_FLUSH }).toString('utf8');
      const rank = new Map<string, number>();
      for (const line of csv.split('\n', 50_000)) { const [n, d] = line.trim().split(','); if (d) rank.set(d, Number(n)); }
      tranco = { at: Date.now(), rank };
    } catch { tranco = { at: Date.now() - 6 * 86_400_000, rank: tranco?.rank ?? new Map() }; } // retry in a day
  }
  return tranco.rank.get(domain) ?? null;
}

/** True when the ICP is below enterprise size and the domain is a top-20k site (almost always a 1000+ company). */
export const tooBigFor = (sizes: string[], rank: number | null) => !!rank && rank <= 20_000 && sizes.length > 0 && !sizes.includes('1000+');

/** Rule-based fit for when there's no AI key: industry words on the site, country hints, obvious non-buyers. */
export function ruleFit(icp: IcpBrief, domain: string, siteText: string) {
  if (!siteText) return { fit: 'maybe' as const, industry: '', country: '', reasons: 'Website could not be read' };
  if (NOT_A_BUYER.test(siteText.slice(0, 3000))) return { fit: 'no' as const, industry: '', country: '', reasons: 'Looks like a staffing firm, school or public body' };
  if (INVESTOR.test(siteText.slice(0, 3000))) return { fit: 'no' as const, industry: '', country: '', reasons: 'Investment firm, not an operating company' };
  const ind = icp.industries.find((i) => INDUSTRY_WORDS[i]?.test(siteText) || siteText.toLowerCase().includes(i.toLowerCase()));
  const kw = icp.keywords.some((k) => siteText.toLowerCase().includes(k.toLowerCase()));
  const country = countryOf(domain, siteText);
  const countryOk = !icp.countries.length || !country || icp.countries.includes(country);
  if (!countryOk) return { fit: 'no' as const, industry: ind ?? '', country: country ?? '', reasons: `Based in ${country}, outside the ICP` };
  const industryOk = !icp.industries.length || !!ind || kw;
  const fit = industryOk && country ? 'yes' as const : industryOk || country ? 'maybe' as const : 'no' as const;
  return { fit, industry: ind ?? '', country: country ?? '', reasons: [ind ? `${ind} terms on the site` : 'industry unclear', country ? `based in ${country}` : 'country unclear'].join('; ') };
}

/** Contact and about pages, where addresses usually are. Read only when the homepage leaves the country unclear. */
export async function addressText(domain: string) {
  const out: string[] = [];
  for (const p of ['/contact', '/contact-us', '/about', '/about-us']) {
    const r = await get(`https://${domain}${p}`);
    if (r && r.status < 400) out.push(cheerio.load(r.text)('body').text().replace(/\s+/g, ' ').slice(0, 4000));
    if (out.length >= 2) break;
  }
  return out.join(' ');
}

/* ---------- The open Y Combinator directory (startups) ---------- */

interface YcCompany { name: string; website?: string; one_liner?: string; long_description?: string; industry?: string; subindustry?: string; tags?: string[]; team_size?: number; all_locations?: string; isHiring?: boolean; status?: string }
const YC_PLACE: Record<string, RegExp> = {
  'United States': /\b(USA|United States)\b/, 'United Kingdom': /United Kingdom|\bUK\b/, India: /\bIndia\b/, Singapore: /Singapore/, Australia: /Australia/,
  Europe: /Germany|France|Netherlands|Spain|Italy|Sweden|Denmark|Ireland|Finland|Norway|Poland|Portugal|Switzerland|Austria|Belgium|Estonia/,
  'Middle East': /United Arab Emirates|UAE|Saudi|Qatar|Israel|Bahrain/,
};
let ycCache: { at: number; rows: YcCompany[] } | null = null;

const inSizeBand = (n: number | undefined, bands: string[]) => {
  if (!bands.length || !n) return true;
  return bands.some((b) => { const [lo, hi] = b.includes('+') ? [Number(b.replace('+', '')), Infinity] : b.split('-').map(Number); return n >= lo && n <= hi; });
};

/** YC companies that match the ICP's industries, size bands and countries. Active and hiring first. */
export async function ycCandidates(icp: IcpBrief, limit = 50): Promise<{ domain: string; name: string; why: string; size?: number; country?: string }[]> {
  if (!ycCache || Date.now() - ycCache.at > 86_400_000) {
    const rows = await getJson<YcCompany[]>('https://yc-oss.github.io/api/companies/all.json', { timeoutMs: 30000, maxBytes: 30_000_000 });
    if (!rows) return [];
    ycCache = { at: Date.now(), rows };
  }
  const want = icp.industries.map((i) => i.toLowerCase());
  const out = ycCache.rows.filter((c) => {
    if (!c.website || (c.status && c.status !== 'Active')) return false;
    const hay = `${c.industry} ${c.subindustry} ${(c.tags ?? []).join(' ')} ${c.one_liner}`.toLowerCase();
    const industryOk = !want.length || want.some((w) => hay.includes(w.toLowerCase()) || (INDUSTRY_WORDS[icp.industries[want.indexOf(w)]]?.test(hay) ?? false));
    const loc = c.all_locations ?? '';
    const countryOk = !icp.countries.length || icp.countries.some((ct) => (YC_PLACE[ct] ?? new RegExp(ct, 'i')).test(loc));
    return industryOk && countryOk && inSizeBand(c.team_size, icp.sizes);
  }).sort((a, b) => Number(!!b.isHiring) - Number(!!a.isHiring));
  return out.slice(0, limit).map((c) => ({ domain: normDomain(c.website!), name: c.name, why: `YC directory: ${c.one_liner ?? c.industry ?? ''}`.trim(), size: c.team_size, country: c.all_locations?.split(';')[0] })).filter((c) => c.domain);
}

/* ---------- Landing-page preview: a few real companies in the news for a described buyer ---------- */

export interface PreviewCompany { name: string; domain: string; signal: string; title: string; url: string; source: string; at: string; why?: string }

/** Trigger searches most likely to name a company, best first. */
const PREVIEW_TRIGGERS = ['Funding round', 'New facility or expansion', 'System change', 'New sales leader', 'New operations leader', 'Acquisition'];

/**
 * Up to `max` companies in the last 3 weeks' news for this buyer, each with its domain and the headline.
 * No AI and no contacts: names come from headline subjects, domains from the name lookup.
 * shortcut: headline subjects only, so some news never yields a name; upgrade to companiesInHeadlines if previews come back thin.
 */
export async function previewSearch(icp: IcpBrief, max = 8, searches = 3): Promise<PreviewCompany[]> {
  const triggers = defaultTriggers(icp).sort((a, b) => PREVIEW_TRIGGERS.indexOf(a.label) - PREVIEW_TRIGGERS.indexOf(b.label)).filter((t) => PREVIEW_TRIGGERS.includes(t.label));
  const seen = new Set<string>();
  const out: PreviewCompany[] = [];
  for (const t of triggers.slice(0, searches)) {
    for (const h of await searchNews(t.query, 21).catch(() => [] as Headline[])) {
      if (out.length >= max) break;
      const name = headlineSubject(h.title);
      const key = name ? normName(name) : '';
      if (!name || !key || seen.has(key)) continue;
      seen.add(key);
      const r = await resolveDomain(name, icp.countries).catch(() => null);
      if (r) out.push({ name: r.name || name, domain: r.domain, signal: t.label, title: h.title, url: h.url, source: h.source, at: h.at.toISOString() });
    }
    if (out.length >= max) break;
  }
  return out;
}
