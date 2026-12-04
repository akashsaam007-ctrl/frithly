/**
 * Read a typed buyer description ("US logistics firms, 20 to 100 staff, hiring ops leads") into the
 * onboarding picks. Only fills what it can read with confidence; the user sees and edits every pick.
 */
export const BUYER_INDUSTRIES = ['SaaS', 'Fintech', 'Developer tools', 'Security', 'Logistics', 'Healthtech', 'Retail', 'Manufacturing', 'Agencies', 'Data'];
export const BUYER_SIZES = ['1-10', '11-50', '51-200', '201-1000', '1000+'];
export const BUYER_REGIONS = ['India', 'United States', 'United Kingdom', 'Europe', 'Middle East', 'Singapore', 'Australia'];

const IND: [string, RegExp][] = [
  ['SaaS', /\b(saas|software)\b/i],
  ['Fintech', /\b(fintech|finance|financial|payments?|banks?|banking|insurance|insurtech)\b/i],
  ['Developer tools', /\b(dev ?tools?|developer|devops|api companies)\b/i],
  ['Security', /\b(security|cyber ?security|infosec)\b/i],
  ['Logistics', /\b(logistics|freight|shipping|trucking|supply chain|warehous\w*)\b/i],
  ['Healthtech', /\b(health ?tech|health ?care|healthcare|medical|clinics?|hospitals?)\b/i],
  ['Retail', /\b(retail|e-?commerce|d2c|dtc|shops?|stores?)\b/i],
  ['Manufacturing', /\bmanufactur\w*/i],
  ['Agencies', /\bagenc(y|ies)\b/i],
  ['Data', /\b(data|analytics|ai companies)\b/i],
];
const REG: [string, RegExp][] = [
  ['United States', /\b(us|usa|u\.s\.|united states|america|american)\b/i],
  ['United Kingdom', /\b(uk|u\.k\.|united kingdom|britain|british|england|london)\b/i],
  ['India', /\b(india|indian|bengaluru|bangalore|mumbai|delhi)\b/i],
  ['Europe', /\b(europe|european|eu|germany|france|netherlands|nordics|spain|italy)\b/i],
  ['Middle East', /\b(middle east|uae|dubai|saudi|gcc|qatar)\b/i],
  ['Singapore', /\bsingapore\b/i],
  ['Australia', /\b(australia|australian|aus|sydney|melbourne)\b/i],
];
const BUCKETS: [string, number, number][] = [['1-10', 1, 10], ['11-50', 11, 50], ['51-200', 51, 200], ['201-1000', 201, 1000], ['1000+', 1001, Infinity]];

const N = String.raw`(\d[\d,]*k?)`;
const UNIT = String.raw`\s*(?:staff|people|employees|ppl|headcount)`;
const num = (x: string) => (/k$/i.test(x) ? parseFloat(x) * 1000 : Number(x.replace(/,/g, '')));

/** "20 to 100 staff", "50+ employees", "under 50 people". A bare range only counts if the text talks about staff. */
function sizeRange(t: string): [number, number] | null {
  let m = new RegExp(`${N}\\s*(?:-|–|to)\\s*${N}`, 'i').exec(t);
  if (m && new RegExp(UNIT, 'i').test(t)) return [num(m[1]), num(m[2])];
  m = new RegExp(`${N}\\s*\\+${UNIT}|(?:over|more than|at least)\\s*${N}${UNIT}`, 'i').exec(t);
  if (m) return [num(m[1] ?? m[2]) + 1, Infinity]; // "1,000+" means more than 1,000: not the 201-1000 bucket
  m = new RegExp(`(?:under|fewer than|less than|up to)\\s*${N}${UNIT}`, 'i').exec(t);
  return m ? [1, num(m[1])] : null;
}

export interface BuyerPicks { industries: string[]; sizes: string[]; countries: string[]; roles: string }

export function parseBuyer(text: string): BuyerPicks {
  const t = (text ?? '').slice(0, 400);
  const r = sizeRange(t);
  const roles = /\bhiring\s+(?:for\s+|an?\s+)?([^,.;]+)/i.exec(t)?.[1].trim() ?? '';
  return {
    industries: IND.filter(([, re]) => re.test(t)).map(([k]) => k),
    sizes: r ? BUCKETS.filter(([, lo, hi]) => lo <= r[1] && hi >= r[0]).map(([k]) => k) : [],
    countries: REG.filter(([, re]) => re.test(t)).map(([k]) => k),
    roles: roles.replace(/\s+(?:and|or)\s+/gi, ', '),
  };
}

export interface IcpSuggestion extends BuyerPicks { titles: string; sells: string }

/** Keep only answers onboarding can show: known options, short plain strings. Anything else is dropped. */
export function cleanPicks(raw: Record<string, unknown>): IcpSuggestion {
  const list = (v: unknown, allowed: string[]) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => allowed.includes(x as string)))] : []);
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  return {
    industries: list(raw.industries, BUYER_INDUSTRIES),
    sizes: list(raw.sizes, BUYER_SIZES),
    countries: list(raw.countries, BUYER_REGIONS),
    titles: str(raw.titles, 200),
    roles: str(raw.roles, 200),
    sells: str(raw.sells, 200),
  };
}
