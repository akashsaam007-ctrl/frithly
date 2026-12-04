/**
 * Slack and Zapier (we post to a link the user pasted), Calendly (personal access token) and Google Calendar
 * (sign-in, read-only). The calendars only tell us who booked a meeting; we never write to them.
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
export interface Meeting { id: string; start: string; title: string; emails: string[] }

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
  const { collection } = await calendly<{ collection: { uri: string; name: string; start_time: string }[] }>(token, `/scheduled_events?user=${encodeURIComponent(user)}&status=active&min_start_time=${since}&sort=start_time:asc&count=${max}`);
  const out: Meeting[] = [];
  for (const ev of collection) {
    if (!ev.uri.startsWith(CALENDLY())) continue; // we only follow Calendly's own links with the token
    const { collection: inv } = await calendly<{ collection: { email: string }[] }>(token, `${ev.uri}/invitees?count=50`);
    out.push({ id: ev.uri, start: ev.start_time, title: ev.name, emails: inv.map((i) => i.email.toLowerCase()) });
  }
  return out;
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

const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly';
export function googleAuthUrl(state: string, redirectUri: string) {
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? '', redirect_uri: redirectUri, response_type: 'code', scope: GOOGLE_SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state })}`;
}
export async function googleToken(body: Record<string, string>) {
  const r = await fetch(process.env.GOOGLE_TOKEN_URL ?? 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? '', client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '', ...body }), signal: AbortSignal.timeout(15_000) });
  const d = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string };
  if (!r.ok || !d.access_token) throw new CrmError(`Google: ${d.error_description ?? d.error ?? r.status}`, d.error === 'invalid_grant' ? 401 : r.status);
  return d;
}
export async function googleExchangeCode(code: string, redirectUri: string) {
  const t = await googleToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  if (!t.refresh_token) throw new Error('Google didn’t return offline access. Remove Frithly from your Google account’s third-party access and try again.');
  const cal = await googleGet<{ id: string }>(t.access_token!, '/calendars/primary');
  return { refresh: t.refresh_token, account: cal.id };
}
async function googleGet<T>(access: string, path: string): Promise<T> {
  const r = await fetch(`${process.env.GOOGLE_CALENDAR_API_URL ?? 'https://www.googleapis.com/calendar/v3'}${path}`, { headers: { Authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new CrmError(`Google Calendar: ${r.status}`, r.status);
  return r.json() as Promise<T>;
}

/** Events on the primary calendar changed since `since` (invites included), with attendee emails. */
export async function googleMeetings(refresh: string, since: Date): Promise<Meeting[]> {
  const { access_token } = await googleToken({ grant_type: 'refresh_token', refresh_token: refresh });
  const q = new URLSearchParams({ updatedMin: since.toISOString(), singleEvents: 'true', showDeleted: 'false', maxResults: '250', timeMin: new Date(Date.now() - 864e5).toISOString() });
  const { items = [] } = await googleGet<{ items?: { id: string; status?: string; summary?: string; start?: { dateTime?: string; date?: string }; attendees?: { email: string; self?: boolean; resource?: boolean }[] }[] }>(access_token!, `/calendars/primary/events?${q}`);
  return items.filter((e) => e.status !== 'cancelled' && e.attendees?.length).map((e) => ({
    id: e.id, start: e.start?.dateTime ?? e.start?.date ?? '', title: e.summary ?? 'Meeting',
    emails: e.attendees!.filter((a) => !a.self && !a.resource).map((a) => a.email.toLowerCase()),
  }));
}
