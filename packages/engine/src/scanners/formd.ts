import { get } from '../http';

/**
 * New US companies from SEC Form D (private raises), read from EDGAR's public daily index.
 * EDGAR asks for a User-Agent with a contact email and at most 10 requests a second; http.ts keeps us well under.
 */
// EDGAR's fair-access policy permits automated reads of /Archives with a declared User-Agent; its robots.txt is fetched with ours otherwise, so skip it.
// Read on each call: the user agent can be changed in admin → Keys while the worker runs.
const SEC = () => ({ skipRobots: true, headers: { 'user-agent': process.env.SEC_USER_AGENT ?? 'Frithly support@frithly.com' } });

export interface FormD { name: string; cik: string; state: string | null; industry: string; amount: number | null; filedAt: Date; url: string }

/** Industry groups worth selling to, with the label kept in the pool. Funds, real estate, banks, energy and the rest are left out. */
const INDUSTRIES: Record<string, string> = {
  Computers: 'Technology', Telecommunications: 'Technology', 'Other Technology': 'Technology',
  Biotechnology: 'Healthcare', Pharmaceuticals: 'Healthcare', 'Other Health Care': 'Healthcare', 'Hospitals and Physicians': 'Healthcare',
  'Business Services': 'Business services', Manufacturing: 'Manufacturing', Retailing: 'Retail',
};
/** Investment vehicles file Form D too; their names give them away. */
const VEHICLE = /\b(fund|funds|l\.?p\.?|partners|capital|holdings|spv|investors?|reit|trust|series [a-z0-9-]+ (of|a series)|co-invest|feeder|opportunit(y|ies))\b/i;
const US_STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`))?.[1] ?? null;
const unxml = (s: string) => s.replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** Rows of form type exactly "D" (amendments "D/A" are old news) from one day's form index. */
export function parseFormIndex(text: string): { name: string; cik: string; date: string; file: string }[] {
  const out: { name: string; cik: string; date: string; file: string }[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^D\s{2,}(.+?)\s{2,}(\d+)\s+(\d{8})\s+(edgar\/data\/\S+\.txt)\s*$/);
    if (m) out.push({ name: m[1]!.trim(), cik: m[2]!, date: m[3]!, file: m[4]! });
  }
  return out;
}

/** One filing's primary_doc.xml → a company, or null when it's a fund, an amendment, foreign, or outside the industries above. */
export function parseFormD(xml: string, filedAt: Date, url: string): FormD | null {
  if (tag(xml, 'isAmendment') === 'true') return null;
  const industry = INDUSTRIES[tag(xml, 'industryGroupType') ?? ''];
  const name = unxml(tag(xml, 'entityName') ?? '');
  if (!industry || !name || VEHICLE.test(name)) return null;
  const state = tag(xml, 'stateOrCountry');
  const sold = Number(tag(xml, 'totalAmountSold'));
  const offered = Number(tag(xml, 'totalOfferingAmount'));
  // Only money actually sold counts as raised; an offering with nothing sold yet is "filed to raise" (amount null).
  const amount = sold > 0 ? sold : null;
  // shortcut: under $100k is mostly side projects and friends-and-family rounds; tune once we see real hit rates.
  if (Math.max(sold || 0, offered || 0) < 100_000) return null;
  return { name, cik: tag(xml, 'cik') ?? '', state: state && US_STATES.has(state) ? state : null, industry, amount, filedAt, url };
}

/** Every new Form D filed on `day` (UTC date), filtered as above. Null when EDGAR can't be read (not the same as none filed). */
export async function formDFilings(day: Date, max = 400): Promise<FormD[] | null> {
  const ymd = day.toISOString().slice(0, 10).replace(/-/g, '');
  const qtr = Math.floor(day.getUTCMonth() / 3) + 1;
  const idx = await get(`https://www.sec.gov/Archives/edgar/daily-index/${day.getUTCFullYear()}/QTR${qtr}/form.${ymd}.idx`, SEC());
  if (!idx) return null;
  if (idx.status === 404) return []; // weekend or holiday: no index that day
  if (idx.status >= 400) return null;
  const filedAt = new Date(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}T12:00:00Z`);
  const out: FormD[] = [];
  for (const r of parseFormIndex(idx.text).filter((x) => !VEHICLE.test(x.name)).slice(0, max)) {
    const acc = r.file.split('/').pop()!.replace(/\.txt$/, '');
    const url = `https://www.sec.gov/Archives/edgar/data/${r.cik}/${acc.replace(/-/g, '')}/primary_doc.xml`;
    const doc = await get(url, SEC());
    if (!doc || doc.status >= 400) continue;
    const f = parseFormD(doc.text, filedAt, `https://www.sec.gov/Archives/edgar/data/${r.cik}/${acc.replace(/-/g, '')}/`);
    if (f) out.push(f);
  }
  return out;
}
