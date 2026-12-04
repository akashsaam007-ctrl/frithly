/**
 * Work email finder: cheapest step first, stop as soon as one confirms.
 *
 *   1. Our memory: the company's format, learned from colleagues confirmed before, is tried first.
 *   2. Our checker: asks the company's own mail server (free; needs port 25).
 *   3. Paid providers, only when 2 couldn't confirm, at most `maxPaid` tries per person.
 *   4. Nothing confirmed: a catch-all domain gets a guess marked low (or medium when the company's
 *      format is known); everything else gets no email.
 *
 * Every result carries a confidence: high sends normally, medium needs the user to confirm,
 * low is never sent.
 */
import { allEmailCandidates, emailConfidence, patternOf, PERSONAL_DOMAINS, splitName, type Confidence } from '@frithly/core';
import { checkAddresses, type CheckOptions, type MailboxReport } from './mailbox';
import { providerOrder, type Provider, type ProviderResult } from './providers';
import { finderMode, type DomainCache } from './verify';

export interface WorkEmail {
  email: string | null;
  status: 'valid' | 'catch_all' | 'invalid' | 'unknown' | 'none';
  confidence: Confidence | null;
  /** Where the address came from: smtp (our checker), a provider's name, pattern (a guess), or skip/off/none. */
  source: string;
  pattern?: string;
  learned: DomainCache;
  /** Paid provider calls made (each bills only if it found something). */
  paidTries: number;
  /** What happened, step by step, for the logs and for the user. */
  trail: string[];
}

export interface FindOptions {
  cache?: DomainCache;
  companySize?: string | null;
  /** Paid provider tries for this person. Default 2: after two, more providers cost more than they find. */
  maxPaid?: number;
  /** Providers to use, in order (default: configured order, every one with a key, none paused). */
  providers?: Provider[];
  /** Providers whose addresses bounced too often; tried last. */
  demoted?: string[];
  checker?: CheckOptions;
}

const RANK: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };

export async function findWorkEmail(fullName: string, rawDomain: string, o: FindOptions = {}): Promise<WorkEmail> {
  const domain = rawDomain.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').split('/')[0];
  const cache = o.cache ?? {};
  const trail: string[] = [];
  const base = { learned: {} as DomainCache, paidTries: 0, trail };
  if (PERSONAL_DOMAINS.has(domain)) return { ...base, email: null, status: 'none', confidence: null, source: 'skip' };
  if (finderMode() === 'off') return { ...base, email: null, status: 'unknown', confidence: null, source: 'off' };
  const { first, last } = splitName(fullName);
  const cands = allEmailCandidates(fullName, domain, cache.pattern ?? undefined);
  if (!first || !cands.length) return { ...base, email: null, status: 'none', confidence: null, source: 'none' };

  const providerList = o.providers ?? providerOrder();
  const learned: DomainCache = {};
  let report: MailboxReport | null = null;
  let route: 'catch_all' | 'not_found' | 'unclear' = cache.catchAll ? 'catch_all' : 'unclear';

  /* 1 + 2. Our checker, with the company's known format first in line. Skipped on known catch-all domains. */
  if (finderMode() === 'smtp' && cache.catchAll !== true) {
    report = await checkAddresses(domain, cands, { max: 12, stopAtFirstValid: true, ...o.checker });
    learned.mx = report.mx;
    learned.catchAll = report.catchAll;
    if (!report.mx && !report.error) {
      trail.push('no mail server');
      return { ...base, learned, email: null, status: 'invalid', confidence: null, source: 'smtp' };
    }
    if (report.best) {
      const pattern = report.best.pattern;
      const confidence = emailConfidence({ via: 'checker', pattern, knownPattern: cache.pattern, companySize: o.companySize });
      trail.push(`checker confirmed ${report.best.email} (${confidence})`);
      if (confidence === 'high' && pattern) learned.pattern = pattern;
      // A weak hit (dana@ at a big company) may still be someone else: let a provider weigh in if one is set up.
      if (confidence !== 'low' || !providerList.length) return { ...base, learned, email: report.best.email, status: 'valid', confidence, source: 'smtp', pattern };
      trail.push('first-name address at a bigger company; asking a provider');
    }
    if (report.catchAll) route = 'catch_all';
    else if (report.results.length && report.results.every((r) => r.status === 'invalid')) route = 'not_found';
    trail.push(`checker: ${route === 'catch_all' ? 'accepts every address' : route === 'not_found' ? 'rejected every combination' : report.note ?? 'no clear answer'}`);
  }

  /* 3. Paid providers. */
  const rejected = new Set(report?.results.filter((r) => r.status === 'invalid').map((r) => r.email) ?? []);
  const confirmedByChecker = report?.best?.email ?? null;
  const demoted = new Set(o.demoted ?? []);
  const providers = [...providerList].sort((a, b) => Number(demoted.has(a.name)) - Number(demoted.has(b.name)));
  const maxPaid = o.maxPaid ?? 2;
  const found: (ProviderResult & { confidence: Confidence; pattern?: string })[] = [];
  let paidTries = 0;
  for (const p of providers) {
    if (paidTries >= maxPaid) break;
    const r = await p.find({ first, last, full: fullName, domain });
    if (r.status === 'error') { trail.push(`${p.name}: ${r.detail ?? 'failed'}`); continue; }
    paidTries++;
    if (!r.email) { trail.push(`${p.name}: nothing found`); continue; }
    if (rejected.has(r.email)) { trail.push(`${p.name}: ${r.email}, but the mail server says no such mailbox`); continue; }
    const pattern = patternOf(r.email, fullName) ?? undefined;
    const agreed = found.some((f) => f.email === r.email) || confirmedByChecker === r.email;
    const confidence = emailConfidence({ via: 'provider', providerStatus: r.status === 'valid' ? 'valid' : 'risky', pattern, knownPattern: cache.pattern, agreed, companySize: o.companySize });
    found.push({ ...r, confidence, pattern });
    trail.push(`${p.name}: ${r.email} (${r.status}, ${confidence})`);
    if (r.status === 'valid' && confidence === 'high') break;
  }
  const best = found.sort((a, b) => Number(b.status === 'valid') - Number(a.status === 'valid') || RANK[b.confidence] - RANK[a.confidence])[0];
  if (best) {
    if (best.confidence === 'high' && best.pattern) learned.pattern = best.pattern;
    return { ...base, learned, paidTries, email: best.email, status: best.status === 'valid' ? 'valid' : 'catch_all', confidence: best.confidence, source: best.provider, pattern: best.pattern };
  }
  // The checker's weak hit, if nothing better turned up.
  if (report?.best) {
    const pattern = report.best.pattern;
    return { ...base, learned, paidTries, email: report.best.email, status: 'valid', confidence: emailConfidence({ via: 'checker', pattern, knownPattern: cache.pattern, companySize: o.companySize }), source: 'smtp', pattern };
  }

  /* 4. Nothing confirmed. */
  if (route === 'catch_all' || finderMode() === 'prospeo') {
    const guess = (cache.pattern && cands.find((c) => c.pattern === cache.pattern)) || cands.find((c) => c.pattern === '{f}.{l}') || cands[0];
    const confidence = emailConfidence({ via: 'guess', pattern: guess.pattern, knownPattern: cache.pattern });
    trail.push(`guess ${guess.email} (${confidence})`);
    return { ...base, learned, paidTries, email: guess.email, status: 'catch_all', confidence, source: 'pattern', pattern: guess.pattern };
  }
  return { ...base, learned, paidTries, email: null, status: route === 'not_found' ? 'invalid' : 'unknown', confidence: null, source: providers.length ? 'waterfall' : 'smtp' };
}
