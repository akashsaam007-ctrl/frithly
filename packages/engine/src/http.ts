import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isPublicUrl } from './ssrf';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Polite fetch for everything the engine reads. Goal: never give a site a reason to block us.
 *
 * - Identifies itself (FrithlyBot with a contact URL) and respects robots.txt on company sites.
 * - Requests to one site wait in line (even across parallel scans), spaced by that site's gap.
 * - Careful hosts (ADP, Workday, Paylocity, UKG, iCIMS, Google News, Bing, crt.sh) get longer gaps
 *   plus hourly and daily caps. When a cap is used up, the request is not made at all (callers treat
 *   that as "can't read right now", never as "empty").
 * - The first refusal (429, 403, 503, "Access Denied", a captcha page) pauses every request to that
 *   site: 30 minutes, doubling on each repeat up to 48 hours, or the site's own Retry-After if longer.
 *   Pauses are saved to disk so a restart doesn't hit a site that just refused us.
 */
const UA = process.env.SCANNER_USER_AGENT ?? 'FrithlyBot/1.0 (+https://frithly.com/bot)';
const DEFAULT_GAP_MS = Number(process.env.SCANNER_MIN_GAP_MS ?? 1500);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Policy { gapMs: number; perHour: number; perDay: number }
/** Matched against the group (registrable domain); first match wins. */
const POLICIES: [RegExp, Policy][] = [
  [/^adp\.com$/, { gapMs: 10_000, perHour: 40, perDay: 300 }],
  [/^(myworkdayjobs|myworkdaysite)\.com$/, { gapMs: 4_000, perHour: 150, perDay: 1500 }],
  [/^paylocity\.com$/, { gapMs: 6_000, perHour: 80, perDay: 700 }],
  [/^(ultipro\.com|ukg\.net)$/, { gapMs: 6_000, perHour: 80, perDay: 700 }],
  [/^icims\.com$/, { gapMs: 6_000, perHour: 80, perDay: 700 }],
  [/^(jobvite|applytojob|bamboohr|breezy|recruitee|teamtailor|rippling|smartrecruiters|workable)\.(com|hr)$/, { gapMs: 3_000, perHour: 200, perDay: 2500 }],
  [/^(greenhouse\.io|lever\.co|ashbyhq\.com)$/, { gapMs: 1_500, perHour: 400, perDay: 6000 }],
  [/^google\.com$/, { gapMs: 4_000, perHour: 100, perDay: 1200 }],
  [/^bing\.com$/, { gapMs: 4_000, perHour: 100, perDay: 1200 }],
  [/^crt\.sh$/, { gapMs: 6_000, perHour: 60, perDay: 600 }],
  [/^clearbit\.com$/, { gapMs: 1_000, perHour: 300, perDay: 3000 }],
  // GitHub allows 60 requests an hour without a token and 5,000 with one.
  [/^github\.com$/, process.env.GITHUB_TOKEN ? { gapMs: 1_000, perHour: 4000, perDay: 40_000 } : { gapMs: 2_000, perHour: 50, perDay: 1000 }],
  [/^githubusercontent\.com$/, { gapMs: 500, perHour: 1500, perDay: 15_000 }],
  [/^(yc-oss\.github\.io|github\.io|tranco-list\.eu)$/, { gapMs: 5_000, perHour: 10, perDay: 50 }],
  [/^ycombinator\.com$/, { gapMs: 3_000, perHour: 60, perDay: 500 }],
  // EDGAR allows 10 a second; we use well under half.
  [/^sec\.gov$/, { gapMs: 250, perHour: 3000, perDay: 8000 }],
];
/** Any other site (mostly company websites): one request every 1.5 s, at most 60 an hour. */
const DEFAULT_POLICY: Policy = { gapMs: DEFAULT_GAP_MS, perHour: 60, perDay: 400 };

const TWO_PART_TLD = /\.(co|com|org|net|ac|gov)\.[a-z]{2}$/;
/** Subdomains share one budget: acme.wd5.myworkdayjobs.com and globex.wd1.myworkdayjobs.com are both myworkdayjobs.com. */
export function hostGroup(host: string) {
  const h = host.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
  if (/^[\d.]+$/.test(h) || h === 'localhost') return host.toLowerCase();
  const parts = h.split('.');
  return parts.slice(TWO_PART_TLD.test(h) ? -3 : -2).join('.');
}
const policyFor = (group: string) => POLICIES.find(([re]) => re.test(group))?.[1] ?? DEFAULT_POLICY;

interface HostState { next: number; hour: { at: number; n: number }; day: { at: number; n: number }; strikes: number; blockedUntil: number; reason?: string }
const state = new Map<string, HostState>();
const STATE_FILE = process.env.HOST_STATE_FILE ?? join(homedir(), '.frithly', 'host-state.json');

function load() {
  try {
    const saved = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as Record<string, { blockedUntil: number; strikes: number; reason?: string }>;
    for (const [g, s] of Object.entries(saved)) if (s.blockedUntil > Date.now()) state.set(g, { ...fresh(), ...s });
  } catch { /* first run */ }
}
function save() {
  const out: Record<string, { blockedUntil: number; strikes: number; reason?: string }> = {};
  for (const [g, s] of state) if (s.blockedUntil > Date.now()) out[g] = { blockedUntil: s.blockedUntil, strikes: s.strikes, reason: s.reason };
  try { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(out)); } catch { /* read-only disk: pauses still hold in memory */ }
}
const fresh = (): HostState => ({ next: 0, hour: { at: Date.now(), n: 0 }, day: { at: Date.now(), n: 0 }, strikes: 0, blockedUntil: 0 });
let loaded = false;
function st(group: string) {
  if (!loaded) { loaded = true; load(); }
  let s = state.get(group);
  if (!s) { s = fresh(); state.set(group, s); }
  return s;
}

/** Why a request to this group can't go out right now, or null if it can. */
function refusal(group: string, s: HostState, p: Policy) {
  const now = Date.now();
  if (s.blockedUntil > now) return `paused until ${new Date(s.blockedUntil).toISOString()} (${s.reason ?? 'refused'})`;
  if (now - s.hour.at > 3_600_000) s.hour = { at: now, n: 0 };
  if (now - s.day.at > 86_400_000) s.day = { at: now, n: 0 };
  if (s.hour.n >= p.perHour) return 'hourly limit reached';
  if (s.day.n >= p.perDay) return 'daily limit reached';
  return null;
}

/** Takes the next free slot for this group (so parallel callers queue instead of bursting) and waits for it. */
async function slot(group: string, s: HostState, p: Policy) {
  const at = Math.max(Date.now(), s.next);
  s.next = at + p.gapMs;
  s.hour.n++; s.day.n++;
  const wait = at - Date.now();
  if (wait > 0) await sleep(wait);
}

const BLOCK_PAGE = /access denied|request unsuccessful|attention required|are you a robot|captcha|cf-chl|unusual traffic|blocked by|too many requests/i;

function strike(group: string, s: HostState, reason: string, retryAfterS?: number) {
  s.strikes++;
  const backoff = Math.min(48 * 3_600_000, 30 * 60_000 * 2 ** (s.strikes - 1));
  s.blockedUntil = Date.now() + Math.max(backoff, (retryAfterS ?? 0) * 1000);
  s.reason = reason;
  save();
  console.warn(JSON.stringify({ t: new Date().toISOString(), scope: 'http', msg: 'host paused', extra: { group, reason, until: new Date(s.blockedUntil).toISOString(), strikes: s.strikes } }));
}

/** Sites currently paused or capped, for logs and the health view. */
export function hostStatus() {
  const now = Date.now();
  return [...state.entries()].filter(([, s]) => s.blockedUntil > now || s.strikes > 0).map(([group, s]) => ({ group, pausedUntil: s.blockedUntil > now ? new Date(s.blockedUntil) : null, strikes: s.strikes, reason: s.reason }));
}
/** Is this host paused right now? Lets callers skip work they know can't happen. */
export const isPaused = (host: string) => st(hostGroup(host)).blockedUntil > Date.now();

const robotsCache = new Map<string, string[]>();
async function disallowed(url: URL): Promise<boolean> {
  if (!robotsCache.has(url.host)) {
    let rules: string[] = [];
    const r = await raw(`${url.protocol}//${url.host}/robots.txt`, {});
    if (r && r.status < 400) {
      let applies = false;
      for (const line0 of r.text.split('\n')) {
        const line = line0.split('#')[0].trim();
        const [k, ...rest] = line.split(':');
        const v = rest.join(':').trim();
        if (/^user-agent$/i.test(k)) applies = v === '*' || /frithly/i.test(v);
        else if (applies && /^disallow$/i.test(k) && v) rules.push(v);
      }
    }
    robotsCache.set(url.host, rules);
  }
  return robotsCache.get(url.host)!.some((p) => url.pathname.startsWith(p));
}

export interface GetOpts { json?: boolean; timeoutMs?: number; skipRobots?: boolean; headers?: Record<string, string>; method?: 'GET' | 'POST'; body?: unknown; maxBytes?: number }

/** The one place a request leaves the engine: limits, queueing and back-off all apply here. */
async function raw(urlStr: string, o: GetOpts): Promise<{ status: number; text: string; url: string } | null> {
  let url: URL;
  try { url = new URL(urlStr); } catch { return null; }
  const group = hostGroup(url.host);
  const p = policyFor(group);
  const s = st(group);
  if (refusal(group, s, p)) return null;
  await slot(group, s, p);
  try {
    // Redirects are followed by hand so each hop is checked against private addresses too.
    let r: Response | null = null;
    for (let hop = 0; hop < 5; hop++) {
      if (!(await isPublicUrl(url))) return null;
      r = await fetch(url, {
        method: o.method ?? 'GET',
        headers: {
          'user-agent': UA, accept: o.json ? 'application/json' : 'text/html,application/xhtml+xml,*/*',
          ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers,
        },
        body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(o.timeoutMs ?? 15000),
      });
      const loc = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
      if (!loc) break;
      url = new URL(loc, url);
      r = null;
    }
    if (!r) return null;
    const text = await r.text();
    const retryAfter = Number(r.headers.get('retry-after')) || undefined;
    // A refusal pauses the whole site. 404s and other 4xx are normal answers, not refusals.
    if (r.status === 429 || r.status === 503) strike(group, s, `HTTP ${r.status}`, retryAfter);
    else if ((r.status === 403 || r.status === 401) && BLOCK_PAGE.test(text.slice(0, 4000))) strike(group, s, `HTTP ${r.status} block page`, retryAfter);
    else if (r.status < 400 && text.length < 20_000 && BLOCK_PAGE.test(text.slice(0, 4000)) && !o.json) strike(group, s, 'block page', retryAfter);
    else if (r.status < 400 && s.strikes) s.strikes = Math.max(0, s.strikes - 1);
    return { status: r.status, text: text.slice(0, o.maxBytes ?? 2_000_000), url: url.toString() };
  } catch {
    return null;
  }
}

/** Returns null on any failure (including "paused" or "limit reached"), so scanners can just move on. */
export async function get(urlStr: string, o: GetOpts = {}): Promise<{ status: number; text: string; url: string } | null> {
  if (!o.skipRobots) {
    try { if (await disallowed(new URL(urlStr))) return null; } catch { return null; }
  }
  return raw(urlStr, o);
}

export async function getJson<T>(url: string, o: Omit<GetOpts, 'json'> = {}): Promise<T | null> {
  const r = await get(url, { skipRobots: true, ...o, json: true });
  if (!r || r.status >= 400) return null;
  try { return JSON.parse(r.text) as T; } catch { return null; }
}

/** Binary downloads (zip files) under the same limits. */
export async function getBytes(urlStr: string, timeoutMs = 60000): Promise<Buffer | null> {
  let url: URL;
  try { url = new URL(urlStr); } catch { return null; }
  const group = hostGroup(url.host);
  const p = policyFor(group); const s = st(group);
  if (refusal(group, s, p)) return null;
  await slot(group, s, p);
  try {
    if (!(await isPublicUrl(url))) return null;
    const r = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 429 || r.status === 503) { strike(group, s, `HTTP ${r.status}`); return null; }
    return r.ok ? Buffer.from(await r.arrayBuffer()) : null;
  } catch { return null; }
}
