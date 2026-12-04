/**
 * Paid email finders, each behind the same small interface, used only after our own checker
 * couldn't confirm an address. All of them bill only when they find an email.
 *
 *   ICYPEAS_API_KEY     Icypeas (cheapest per found email; async: start a search, read it a few seconds later)
 *   LEADMAGIC_API_KEY   LeadMagic (one call; fast)
 *   PROSPEO_API_KEY     Prospeo (kept for anyone already using it)
 *   FINDER_PROVIDERS    optional order, e.g. "icypeas,leadmagic" (default: every provider with a key, in that order)
 */
import { prospeo } from './verify';

export type ProviderStatus = 'valid' | 'risky' | 'none' | 'error';
export interface ProviderResult { provider: string; email: string | null; status: ProviderStatus; detail?: string }
export interface PersonQuery { first: string; last: string; full: string; domain: string }

export interface Provider {
  name: string;
  enabled: () => boolean;
  find: (q: PersonQuery) => Promise<ProviderResult>;
}

/* ---------- Pausing a failing provider ---------- */

const pausedUntil = new Map<string, number>();
const strikes = new Map<string, number>();

export function providerPaused(name: string, now = Date.now()) {
  return (pausedUntil.get(name) ?? 0) > now;
}
/** Out of credits, bad key, rate limit, outages: skip this provider for a while instead of failing every lookup. */
export function pauseProvider(name: string, ms: number) {
  pausedUntil.set(name, Date.now() + ms);
}
function failed(name: string, why: string, ms?: number): ProviderResult {
  const n = (strikes.get(name) ?? 0) + 1;
  strikes.set(name, n);
  // A one-off timeout is normal; repeated failures pause it: 5 min, then 30 min, then an hour.
  if (ms) pauseProvider(name, ms);
  else if (n >= 2) pauseProvider(name, n >= 4 ? 3_600_000 : n >= 3 ? 1_800_000 : 300_000);
  return { provider: name, email: null, status: 'error', detail: why };
}
const ok = (name: string, r: Omit<ProviderResult, 'provider'>): ProviderResult => { strikes.set(name, 0); return { provider: name, ...r }; };
export function resetProviderState() { pausedUntil.clear(); strikes.clear(); }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (e: unknown) => (typeof e === 'string' && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e.trim()) ? e.trim().toLowerCase() : null);

/* ---------- Icypeas ---------- */

/** Certainty grades Icypeas gives a found email. The top two are confirmed with the mail server. */
const ICY_SURE = new Set(['ultra_sure', 'very_sure', 'very_probable']);

export const icypeas: Provider = {
  name: 'icypeas',
  enabled: () => !!process.env.ICYPEAS_API_KEY,
  async find(q) {
    const key = process.env.ICYPEAS_API_KEY!;
    const base = process.env.ICYPEAS_API_URL ?? 'https://app.icypeas.com/api';
    const headers = { Authorization: key, 'Content-Type': 'application/json', Accept: 'application/json' };
    try {
      const r = await fetch(`${base}/email-search`, { method: 'POST', headers, body: JSON.stringify({ firstname: q.first, lastname: q.last, domainOrCompany: q.domain }), signal: AbortSignal.timeout(15_000) });
      if (r.status === 401 || r.status === 403) return failed('icypeas', 'API key refused', 3_600_000);
      if (r.status === 402) return failed('icypeas', 'out of credits', 3_600_000);
      if (r.status === 429) return failed('icypeas', 'rate limited', 60_000);
      if (!r.ok) return failed('icypeas', `HTTP ${r.status}`);
      const start = (await r.json()) as { success?: boolean; item?: { _id?: string }; validationErrors?: unknown };
      const id = start.item?._id;
      if (!start.success || !id) return ok('icypeas', { email: null, status: 'none', detail: 'search not accepted' });

      // Results take a few seconds. Reading is limited (about 30 a minute), so wait between reads.
      for (const wait of [3000, 4000, 5000, 7000, 10_000]) {
        await sleep(wait);
        const rr = await fetch(`${base}/bulk-single-searchs/read`, { method: 'POST', headers, body: JSON.stringify({ mode: 'single', id }), signal: AbortSignal.timeout(15_000) });
        if (rr.status === 429) continue;
        if (!rr.ok) return failed('icypeas', `read HTTP ${rr.status}`);
        const d = (await rr.json()) as { items?: { status?: string; results?: { emails?: { email?: string; certainty?: string }[] } }[] };
        const it = d.items?.[0];
        const st = it?.status ?? '';
        if (['NONE', 'SCHEDULED', 'IN_PROGRESS'].includes(st) || !st) continue;
        if (st === 'INSUFFICIENT_FUNDS') return failed('icypeas', 'out of credits', 3_600_000);
        if (st === 'BAD_INPUT' || st === 'ABORTED') return ok('icypeas', { email: null, status: 'none', detail: st.toLowerCase() });
        const best = (it?.results?.emails ?? []).map((e) => ({ email: clean(e.email), certainty: e.certainty ?? '' })).find((e) => e.email);
        if (!best) return ok('icypeas', { email: null, status: 'none' });
        return ok('icypeas', { email: best.email, status: ICY_SURE.has(best.certainty) ? 'valid' : 'risky', detail: best.certainty });
      }
      return failed('icypeas', 'no result in time');
    } catch (e) {
      return failed('icypeas', (e as Error).message);
    }
  },
};

/* ---------- LeadMagic ---------- */

export const leadmagic: Provider = {
  name: 'leadmagic',
  enabled: () => !!process.env.LEADMAGIC_API_KEY,
  async find(q) {
    const base = process.env.LEADMAGIC_API_URL ?? 'https://api.leadmagic.io/v1';
    try {
      const r = await fetch(`${base}/people/email-finder`, {
        method: 'POST',
        headers: { 'X-API-Key': process.env.LEADMAGIC_API_KEY!, 'Content-Type': 'application/json' },
        body: JSON.stringify({ first_name: q.first, last_name: q.last, domain: q.domain }),
        signal: AbortSignal.timeout(30_000),
      });
      if (r.status === 401 || r.status === 403) return failed('leadmagic', 'API key refused', 3_600_000);
      if (r.status === 402) return failed('leadmagic', 'out of credits', 3_600_000);
      if (r.status === 429) return failed('leadmagic', 'rate limited', (Number(r.headers.get('retry-after')) || 60) * 1000);
      if (!r.ok) return failed('leadmagic', `HTTP ${r.status}`);
      const d = (await r.json()) as { email?: string | null; status?: string | null; domain_mismatch?: boolean; message?: string };
      // An address on some other domain is not this person's work email here.
      if (d.domain_mismatch) return ok('leadmagic', { email: null, status: 'none', detail: 'other domain' });
      const email = clean(d.email);
      if (d.status === 'valid' && email) return ok('leadmagic', { email, status: 'valid' });
      if (email && /catch.?all|risky|accept/i.test(d.status ?? '')) return ok('leadmagic', { email, status: 'risky', detail: d.status ?? '' });
      return ok('leadmagic', { email: null, status: 'none', detail: d.status ?? d.message ?? '' });
    } catch (e) {
      return failed('leadmagic', (e as Error).message);
    }
  },
};

/* ---------- Prospeo (existing) ---------- */

export const prospeoProvider: Provider = {
  name: 'prospeo',
  enabled: () => !!process.env.PROSPEO_API_KEY,
  async find(q) {
    const p = await prospeo(q.full, q.domain);
    if (!p) return failed('prospeo', 'no answer');
    if (!p.email) return ok('prospeo', { email: null, status: 'none' });
    return ok('prospeo', { email: p.email, status: p.status === 'valid' ? 'valid' : 'risky' });
  },
};

const ALL: Record<string, Provider> = { icypeas, leadmagic, prospeo: prospeoProvider };

/** Providers to try, in order: the configured order, every one with a key, none that are paused. */
export function providerOrder(env = process.env.FINDER_PROVIDERS): Provider[] {
  const names = (env ?? 'icypeas,leadmagic,prospeo').split(',').map((s) => s.trim().toLowerCase()).filter((n) => ALL[n]);
  return names.map((n) => ALL[n]).filter((p) => p.enabled() && !providerPaused(p.name));
}

/* ---------- Phones (on request only) ---------- */

export type PhoneResult = { phone: string; source: string } | { phone: null; source: string } | null;

/**
 * A person's direct or mobile number from LeadMagic's Mobile Finder, by work email and/or LinkedIn URL.
 * LeadMagic only charges when it finds one. Null means we couldn't ask (no key, refused, out of credits): try later.
 */
export async function findPhone(q: { workEmail?: string | null; linkedin?: string | null }): Promise<PhoneResult> {
  if (!process.env.LEADMAGIC_API_KEY || (!q.workEmail && !q.linkedin)) return null;
  const base = process.env.LEADMAGIC_API_URL ?? 'https://api.leadmagic.io/v1';
  try {
    const r = await fetch(`${base}/people/mobile-finder`, {
      method: 'POST',
      headers: { 'X-API-Key': process.env.LEADMAGIC_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(q.linkedin ? { profile_url: q.linkedin } : {}), ...(q.workEmail ? { work_email: q.workEmail } : {}) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) return null;
    const d = (await r.json()) as { mobile_number?: string | number | null };
    const raw = d.mobile_number == null ? '' : String(d.mobile_number);
    const digits = raw.replace(/[^\d+]/g, '');
    // A real number has at least 8 digits; anything shorter is noise.
    if (digits.replace(/\D/g, '').length < 8) return { phone: null, source: 'leadmagic' };
    return { phone: digits.startsWith('+') ? digits : `+${digits}`, source: 'leadmagic' };
  } catch {
    return null;
  }
}
