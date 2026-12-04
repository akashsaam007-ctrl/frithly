/** Email address candidates from a person's name and company domain, most common patterns first. */
const strip = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s-]/g, '')
    .trim();

export function splitName(full: string) {
  const parts = strip(full)
    .split(/[\s-]+/)
    .filter((p) => p && !['mr', 'mrs', 'ms', 'dr', 'jr', 'sr', 'ii', 'iii'].includes(p));
  return { first: parts[0] ?? '', last: parts.length > 1 ? parts[parts.length - 1] : '', middle: parts.slice(1, -1) };
}

/**
 * Ordered by how often the pattern is seen at small and mid-size B2B companies.
 * If the domain's pattern is already known (from an earlier verified address), pass it as `knownPattern`
 * and it is tried first.
 */
export const PATTERNS = [
  '{f}', // first@
  '{f}.{l}',
  '{f}{l}',
  '{fi}{l}',
  '{f}{li}',
  '{fi}.{l}',
  '{f}_{l}',
  '{l}',
  '{l}.{f}',
  '{f}-{l}',
  '{l}{fi}',
  '{fi}{li}',
] as const;

export function emailCandidates(fullName: string, domain: string, knownPattern?: string): { email: string; pattern: string }[] {
  const { first: f, last: l } = splitName(fullName);
  if (!f) return [];
  const vars: Record<string, string> = { '{f}': f, '{l}': l, '{fi}': f[0] ?? '', '{li}': l[0] ?? '' };
  const order = knownPattern ? [knownPattern, ...PATTERNS.filter((p) => p !== knownPattern)] : [...PATTERNS];
  const out: { email: string; pattern: string }[] = [];
  const seen = new Set<string>();
  for (const p of order) {
    if (!l && /\{l\}|\{li\}/.test(p)) continue;
    const local = p.replace(/\{fi\}|\{li\}|\{f\}|\{l\}/g, (m) => vars[m]);
    const email = `${local}@${domain.toLowerCase()}`;
    if (!seen.has(email)) {
      seen.add(email);
      out.push({ email, pattern: p });
    }
  }
  return out;
}

/** Less common patterns, tried after PATTERNS when every combination is wanted. */
export const EXTRA_PATTERNS = [
  '{f}.{li}', '{fi}_{l}', '{fi}-{l}', '{l}{f}', '{l}_{f}', '{l}-{f}', '{l}.{fi}', '{li}{f}', '{fi}.{li}', '{f}_{li}',
  '{f}{mi}{l}', '{f}.{mi}.{l}', '{fi}{mi}{l}', '{f}.{m}.{l}', '{f}{m}{l}',
] as const;

/**
 * Every plausible address for a person at a domain, most likely first.
 * Also tries the name read different ways: a compound last name joined ("garciamarquez") and a
 * two-part first name joined ("annemarie"), since companies store those differently.
 */
export function allEmailCandidates(fullName: string, domain: string, knownPattern?: string): { email: string; pattern: string; variant: string }[] {
  const words = strip(fullName).split(/\s+/).filter((p) => p && !['mr', 'mrs', 'ms', 'dr', 'jr', 'sr', 'ii', 'iii'].includes(p));
  if (!words.length) return [];
  const tokens = (w: string) => w.split('-').filter(Boolean);
  const all = words.flatMap(tokens);
  const first = all[0];
  const last = all.length > 1 ? all[all.length - 1] : '';
  const middle = all.slice(1, -1);
  const variants: { label: string; f: string; l: string; m: string }[] = [{ label: 'as written', f: first, l: last, m: middle[0] ?? '' }];
  if (words.length >= 2) {
    const lastWord = tokens(words[words.length - 1]);
    if (lastWord.length > 1) variants.push({ label: 'joined last name', f: first, l: lastWord.join(''), m: '' });
    if (words.length >= 3) variants.push({ label: 'joined last name', f: first, l: words.slice(1).flatMap(tokens).join(''), m: '' });
    const firstWord = tokens(words[0]);
    if (firstWord.length > 1) variants.push({ label: 'joined first name', f: firstWord.join(''), l: last, m: '' });
    if (firstWord.length > 1 && lastWord.length > 1) variants.push({ label: 'joined first and last name', f: firstWord.join(''), l: lastWord.join(''), m: '' });
  }
  const base = knownPattern ? [knownPattern, ...[...PATTERNS, ...EXTRA_PATTERNS].filter((p) => p !== knownPattern)] : [...PATTERNS, ...EXTRA_PATTERNS];
  const out: { email: string; pattern: string; variant: string }[] = [];
  const seen = new Set<string>();
  const d = domain.toLowerCase().replace(/^www\./, '');
  for (const v of variants) {
    const vars: Record<string, string> = { '{f}': v.f, '{l}': v.l, '{fi}': v.f[0] ?? '', '{li}': v.l[0] ?? '', '{m}': v.m, '{mi}': v.m[0] ?? '' };
    for (const p of base) {
      if (!v.l && /\{l\}|\{li\}/.test(p)) continue;
      if (!v.m && /\{m\}|\{mi\}/.test(p)) continue;
      const local = p.replace(/\{fi\}|\{li\}|\{mi\}|\{f\}|\{l\}|\{m\}/g, (k) => vars[k]);
      if (!local || /^[._-]|[._-]$/.test(local)) continue;
      const email = `${local}@${d}`;
      if (!seen.has(email)) { seen.add(email); out.push({ email, pattern: p, variant: v.label }); }
    }
  }
  return out;
}

export function detectPattern(email: string, fullName: string): string | null {
  const [local, domain] = email.toLowerCase().split('@');
  if (!domain) return null;
  return emailCandidates(fullName, domain).find((c) => c.email.split('@')[0] === local)?.pattern ?? null;
}

export const PERSONAL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.in', 'outlook.com', 'hotmail.com', 'live.com',
  'icloud.com', 'proton.me', 'protonmail.com', 'rediffmail.com', 'aol.com', 'zoho.com',
]);

export const ROLE_LOCALS = new Set(['info', 'hello', 'contact', 'sales', 'support', 'admin', 'team', 'office', 'hr', 'careers', 'jobs', 'press', 'marketing']);

/* ---------- How sure we are an address belongs to this person ---------- */

export type Confidence = 'high' | 'medium' | 'low';

/**
 * strong: full first and last name (dana.ruiz@) — almost never someone else's.
 * medium: initial plus last name (druiz@) — usually right, can clash at bigger companies.
 * weak: first name only, last name only, or initials (dana@, ruiz@, dr@) — easily someone else's.
 */
export function patternStrength(p?: string | null): 'strong' | 'medium' | 'weak' | 'unknown' {
  if (!p) return 'unknown';
  const f = p.includes('{f}'), l = p.includes('{l}'), fi = p.includes('{fi}');
  if (f && l) return 'strong';
  if (fi && l) return 'medium';
  return 'weak';
}

/** Up to 20 staff: a first-name address is usually the only person with that name. */
export function isSmallCompany(size?: string | null) {
  const n = (size ?? '').match(/\d[\d,]*/g)?.map((x) => Number(x.replace(/,/g, '')));
  return !!n?.length && Math.max(...n) <= 20;
}

export interface ConfidenceInput {
  /** How the address was found: confirmed by our checker, returned by a provider, or guessed on a catch-all domain. */
  via: 'checker' | 'provider' | 'guess';
  /** Provider's own grade: confirmed with the mail server, or only likely (catch-all). */
  providerStatus?: 'valid' | 'risky';
  pattern?: string | null;
  /** The company's format, learned from colleagues we confirmed before. */
  knownPattern?: string | null;
  /** A second independent source returned the same address. */
  agreed?: boolean;
  companySize?: string | null;
}

export function emailConfidence(i: ConfidenceInput): Confidence {
  const s = patternStrength(i.pattern);
  const matchesKnown = !!i.pattern && !!i.knownPattern && i.pattern === i.knownPattern;
  const small = isSmallCompany(i.companySize);
  if (i.via === 'guess') return matchesKnown ? 'medium' : 'low';
  if (i.via === 'checker') {
    if (matchesKnown || s === 'strong') return 'high';
    if (s === 'medium') return small ? 'high' : 'medium';
    return small ? 'medium' : 'low';
  }
  // Provider
  if (i.providerStatus === 'risky') return matchesKnown || s === 'strong' ? 'medium' : 'low';
  if (i.agreed || matchesKnown || s === 'strong') return 'high';
  if (s === 'medium' || s === 'unknown') return 'medium'; // unknown: a format we don't generate (nicknames), the provider saw it somewhere
  return small ? 'medium' : 'low';
}

/** Which of our patterns produced this address for this person, if any. */
export function patternOf(email: string, fullName: string): string | null {
  const [local, domain] = email.toLowerCase().split('@');
  if (!domain) return null;
  return allEmailCandidates(fullName, domain).find((c) => c.email.split('@')[0] === local)?.pattern ?? null;
}
