/**
 * Slack and Zapier (we post to a link the user pasted), Calendly (personal access token) and Google Calendar
 * and Outlook calendars (calendar.ts). Calendly only tells us who booked a meeting.
 *
 * Google sign-in needs GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET with redirect {APP_URL}/api/calendar/google/callback.
 */
import { CrmError } from './crm';

/** Pasted links decide where data goes: only the services' own hook hosts. */
export const isSlackHook = (u: string) => /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+$/.test(u.trim());
export const isZapierHook = (u: string) => /^https:\/\/hooks\.zapier\.com\/hooks\/catch\/[0-9]+\/[A-Za-z0-9]+\/?$/.test(u.trim());

async function post(url: string, body: unknown, label: string) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  // A deleted Slack/Zapier hook answers 404/410 (Slack also 403 "no_service"): the user must paste a new one.
  if (!r.ok) throw new CrmError(`${label}: ${r.status} ${(await r.text().catch(() => '')).slice(0, 120)}`, [403, 404, 410].includes(r.status) ? 401 : r.status);
}
export const slackPost = (url: string, text: string) => post(url, { text }, 'Slack');
export const zapierPost = (url: string, payload: Record<string, unknown>) => post(url, payload, 'Zapier');

/** A meeting found on a calendar: who it's with, and when. */
export interface Meeting { id: string; start: string; end?: string; title: string; emails: string[]; join?: string | null }

/* ---------- Calendly ---------- */

const CALENDLY = () => process.env.CALENDLY_API_URL ?? 'https://api.calendly.com';
async function calendly<T>(token: string, url: string): Promise<T> {
  const r = await fetch(url.startsWith('http') ? url : CALENDLY() + url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new CrmError(`Calendly: ${r.status}`, r.status);
  return r.json() as Promise<T>;
}

export async function calendlyMe(token: string) {
  const { resource } = await calendly<{ resource: { uri: string; name: string; email: string; scheduling_url: string } }>(token, '/users/me');
  return resource;
}

/** Active events starting from yesterday on, with their invitees' emails. */
export async function calendlyMeetings(token: string, user: string, max = 50): Promise<Meeting[]> {
  const since = new Date(Date.now() - 864e5).toISOString();
  const { collection } = await calendly<{ collection: { uri: string; name: string; start_time: string; end_time?: string; location?: { join_url?: string; location?: string } | null }[] }>(token, `/scheduled_events?user=${encodeURIComponent(user)}&status=active&min_start_time=${since}&sort=start_time:asc&count=${max}`);
  const out: Meeting[] = [];
  for (const ev of collection) {
    if (!ev.uri.startsWith(CALENDLY())) continue; // we only follow Calendly's own links with the token
    const { collection: inv } = await calendly<{ collection: { email: string }[] }>(token, `${ev.uri}/invitees?count=50`);
    const join = ev.location?.join_url ?? (/^https:\/\//.test(ev.location?.location ?? '') ? ev.location!.location! : null);
    out.push({ id: ev.uri, start: ev.start_time, end: ev.end_time, title: ev.name, emails: inv.map((i) => i.email.toLowerCase()), join });
  }
  return out;
}

/* ---------- Cal.com (API key from Settings → Developer → API keys) ---------- */

const CALCOM = () => process.env.CALCOM_API_URL ?? 'https://api.cal.com/v2';
async function calcom<T>(key: string, path: string, init: { method?: string; body?: unknown; version?: string | null } = {}): Promise<T> {
  const r = await fetch(CALCOM() + path, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${key}`, ...(init.version === null ? {} : { 'cal-api-version': init.version ?? '2026-05-01' }), ...(init.body ? { 'content-type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined, signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new CrmError(`Cal.com: ${r.status}`, r.status);
  return r.json() as Promise<T>;
}

export async function calcomMe(key: string) {
  const { data } = await calcom<{ data: { email: string; username?: string | null } }>(key, '/me', { version: null });
  return data;
}

type CalBooking = { uid: string; title?: string; start: string; end?: string; status: string; location?: string | null; attendees?: { email: string }[] };
/**
 * Bookings created or changed since `since`. Asked twice, because a new booking may have no update time yet.
 * Cancelled and rejected ones are left out.
 */
export async function calcomMeetings(key: string, since: Date): Promise<Meeting[]> {
  const q = (k: string) => `/bookings?${k}=${encodeURIComponent(since.toISOString())}&limit=100`;
  const [made, changed] = await Promise.all([calcom<{ data?: CalBooking[] }>(key, q('afterCreatedAt')), calcom<{ data?: CalBooking[] }>(key, q('afterUpdatedAt'))]);
  const byUid = new Map([...(made.data ?? []), ...(changed.data ?? [])].map((b) => [b.uid, b]));
  return [...byUid.values()].filter((b) => !['cancelled', 'rejected'].includes(b.status) && b.attendees?.length).map((b) => ({
    id: b.uid, start: b.start, end: b.end, title: b.title ?? 'Meeting', emails: b.attendees!.map((a) => a.email.toLowerCase()),
    join: /^https:\/\//.test(b.location ?? '') ? b.location! : null,
  }));
}

/** A webhook so a booking reaches Frithly at once. Cal.com signs the body with `secret` (x-cal-signature-256). */
export async function calcomHook(key: string, subscriberUrl: string, secret: string) {
  const { data } = await calcom<{ data: { id: number | string } }>(key, '/webhooks', { method: 'POST', version: null, body: { active: true, subscriberUrl, triggers: ['BOOKING_CREATED', 'BOOKING_RESCHEDULED'], secret } });
  return String(data.id);
}

/* ---------- Sign in to Frithly with Google (name and email only) ---------- */

export function googleLoginUrl(state: string, redirectUri: string) {
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? '', redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile', prompt: 'select_account', state })}`;
}

/** The verified email of the Google account that just signed in. Throws if Google hasn't verified it. */
export async function googleLoginEmail(code: string, redirectUri: string) {
  const t = await googleToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  const r = await fetch(process.env.GOOGLE_USERINFO_URL ?? 'https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Google userinfo ${r.status}`);
  const u = (await r.json()) as { email?: string; email_verified?: boolean; name?: string };
  // An unverified address could belong to someone else: never sign in with it.
  if (!u.email || u.email_verified !== true) throw new Error('Google account email is not verified');
  return { email: u.email.toLowerCase(), name: u.name ?? null };
}

/* ---------- Google Calendar ---------- */

export async function googleToken(body: Record<string, string>) {
  const r = await fetch(process.env.GOOGLE_TOKEN_URL ?? 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? '', client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '', ...body }), signal: AbortSignal.timeout(15_000) });
  const d = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string; error?: string; error_description?: string };
  if (!r.ok || !d.access_token) throw new CrmError(`Google: ${d.error_description ?? d.error ?? r.status}`, d.error === 'invalid_grant' ? 401 : r.status);
  return d;
}
