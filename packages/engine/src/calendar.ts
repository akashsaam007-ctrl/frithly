/**
 * Calendars: Google Calendar and Outlook (Microsoft 365). Used to
 *  - find meetings with contacted companies (attribution: Meeting booked, sequence stopped),
 *  - read free/busy to suggest times in a reply, and send an invite with a video link,
 *  - get pushed a change the moment an invite lands (Google watch channels, Microsoft Graph subscriptions).
 * Only events with attendees are read here; the caller keeps only those that match a prospect. Busy blocks are
 * read live and never stored.
 *
 * Google: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, redirect {APP_URL}/api/calendar/google/callback.
 * Microsoft: MS_CLIENT_ID / MS_CLIENT_SECRET, redirect {APP_URL}/api/calendar/microsoft/callback.
 */
import { CrmError } from './crm';
import { googleToken, type Meeting } from './integrations';

export interface Busy { start: string; end: string }
export interface NewEvent { title: string; start: Date; end: Date; attendee: string; description?: string; tz: string }

/* ---------- Google ---------- */

const G_SCOPES = ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy'];
const G_API = () => process.env.GOOGLE_CALENDAR_API_URL ?? 'https://www.googleapis.com/calendar/v3';

export function googleAuthUrl(state: string, redirectUri: string) {
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? '', redirect_uri: redirectUri, response_type: 'code', scope: G_SCOPES.join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state })}`;
}
/** write: the user allowed creating events (invites); without it we only read. */
export async function googleExchangeCode(code: string, redirectUri: string) {
  const t = await googleToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  if (!t.refresh_token) throw new Error('Google didn’t return offline access. Remove Frithly from your Google account’s third-party access and try again.');
  const cal = await google<{ id: string }>(t.access_token!, '/calendars/primary');
  return { refresh: t.refresh_token, account: cal.id, write: (t.scope ?? '').split(' ').includes(G_SCOPES[0]!) };
}
async function google<T>(access: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`${G_API()}${path}`, {
    method: init.method ?? 'GET', headers: { Authorization: `Bearer ${access}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined, signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new CrmError(`Google Calendar: ${r.status}`, r.status);
  return (r.status === 204 ? undefined : r.json()) as Promise<T>;
}
const gAccess = async (refresh: string) => (await googleToken({ grant_type: 'refresh_token', refresh_token: refresh })).access_token!;

type GEvent = { id: string; status?: string; summary?: string; hangoutLink?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
  attendees?: { email: string; self?: boolean; resource?: boolean }[]; conferenceData?: { entryPoints?: { entryPointType: string; uri: string }[] } };
const gMeeting = (e: GEvent): Meeting => ({
  id: e.id, start: e.start?.dateTime ?? e.start?.date ?? '', end: e.end?.dateTime ?? e.end?.date ?? undefined, title: e.summary ?? 'Meeting',
  emails: (e.attendees ?? []).filter((a) => !a.self && !a.resource).map((a) => a.email.toLowerCase()),
  join: e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? null,
});

/** Events on the primary calendar changed since `since` (invites included), with attendee emails and the video link. */
export async function googleMeetings(refresh: string, since: Date): Promise<Meeting[]> {
  const access = await gAccess(refresh);
  const q = new URLSearchParams({ updatedMin: since.toISOString(), singleEvents: 'true', showDeleted: 'false', maxResults: '250', timeMin: new Date(Date.now() - 864e5).toISOString() });
  const { items = [] } = await google<{ items?: GEvent[] }>(access, `/calendars/primary/events?${q}`);
  return items.filter((e) => e.status !== 'cancelled' && e.attendees?.length).map(gMeeting);
}

export async function googleBusy(refresh: string, from: Date, to: Date): Promise<Busy[]> {
  const access = await gAccess(refresh);
  const r = await google<{ calendars?: Record<string, { busy?: Busy[] }> }>(access, '/freeBusy', { method: 'POST', body: { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: 'primary' }] } });
  return r.calendars?.primary?.busy ?? [];
}

/** Creates the event and emails the invite (Google Meet link included). */
export async function googleInvite(refresh: string, ev: NewEvent): Promise<Meeting> {
  const access = await gAccess(refresh);
  const e = await google<GEvent>(access, '/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all', { method: 'POST', body: {
    summary: ev.title, description: ev.description, start: { dateTime: ev.start.toISOString(), timeZone: ev.tz }, end: { dateTime: ev.end.toISOString(), timeZone: ev.tz },
    attendees: [{ email: ev.attendee }], conferenceData: { createRequest: { requestId: `fr-${Date.now()}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } },
  } });
  return gMeeting(e);
}

/** Push channel: Google calls `address` when the calendar changes. Channels last up to 7 days; renew before. */
export async function googleWatch(refresh: string, address: string, channelId: string, token: string) {
  const access = await gAccess(refresh);
  const r = await google<{ resourceId: string; expiration: string }>(access, '/calendars/primary/events/watch', { method: 'POST', body: { id: channelId, type: 'web_hook', address, token, params: { ttl: String(7 * 86_400) } } });
  return { id: channelId, resourceId: r.resourceId, expires: new Date(Number(r.expiration)).toISOString() };
}
export async function googleUnwatch(refresh: string, channelId: string, resourceId: string) {
  const access = await gAccess(refresh);
  await google(access, '/channels/stop', { method: 'POST', body: { id: channelId, resourceId } }).catch(() => undefined);
}

/* ---------- Outlook (Microsoft Graph) ---------- */

const MS_SCOPES = 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Calendars.ReadWrite';
const GRAPH = () => process.env.MS_GRAPH_URL ?? 'https://graph.microsoft.com/v1.0';

export function msCalendarAuthUrl(state: string, redirectUri: string) {
  return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${new URLSearchParams({ client_id: process.env.MS_CLIENT_ID ?? '', response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: MS_SCOPES, state, prompt: 'select_account' })}`;
}
/** Microsoft rotates refresh tokens: callers must save `refresh` when it changes. */
async function msToken(body: Record<string, string>) {
  const r = await fetch(process.env.MS_TOKEN_URL ?? 'https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: process.env.MS_CLIENT_ID ?? '', client_secret: process.env.MS_CLIENT_SECRET ?? '', scope: MS_SCOPES, ...body }), signal: AbortSignal.timeout(15_000),
  });
  const d = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string };
  if (!r.ok || !d.access_token) throw new CrmError(`Microsoft: ${d.error_description?.split('\n')[0] ?? d.error ?? r.status}`, d.error === 'invalid_grant' ? 401 : r.status);
  return { access: d.access_token, refresh: d.refresh_token };
}
async function graph<T>(access: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(path.startsWith('http') ? path : `${GRAPH()}${path}`, {
    method: init.method ?? 'GET', headers: { Authorization: `Bearer ${access}`, ...(init.body ? { 'content-type': 'application/json' } : {}), Prefer: 'outlook.timezone="UTC"' },
    body: init.body ? JSON.stringify(init.body) : undefined, signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new CrmError(`Outlook: ${r.status}`, r.status);
  return (r.status === 204 ? undefined : r.json()) as Promise<T>;
}
export async function msCalendarExchange(code: string, redirectUri: string) {
  const t = await msToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  if (!t.refresh) throw new Error('Microsoft didn’t return offline access. Try again and accept the permissions.');
  const me = await graph<{ mail?: string; userPrincipalName: string }>(t.access, '/me?$select=mail,userPrincipalName');
  return { refresh: t.refresh, account: (me.mail ?? me.userPrincipalName).toLowerCase() };
}
/** Access for one run; `refresh` is the token to keep from now on. */
export const msAccess = async (refresh: string) => msToken({ grant_type: 'refresh_token', refresh_token: refresh });

type MEvent = { id: string; subject?: string; isCancelled?: boolean; start?: { dateTime: string }; end?: { dateTime: string }; onlineMeeting?: { joinUrl?: string } | null; attendees?: { emailAddress?: { address?: string }; type?: string }[] };
const utc = (s?: string) => (s ? (/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}Z`) : '');
const mMeeting = (e: MEvent, self: string): Meeting => ({
  id: e.id, start: utc(e.start?.dateTime), end: utc(e.end?.dateTime) || undefined, title: e.subject ?? 'Meeting',
  emails: (e.attendees ?? []).filter((a) => a.type !== 'resource').map((a) => (a.emailAddress?.address ?? '').toLowerCase()).filter((x) => x && x !== self),
  join: e.onlineMeeting?.joinUrl ?? null,
});

export async function msMeetings(access: string, self: string, since: Date): Promise<Meeting[]> {
  const q = new URLSearchParams({ $filter: `lastModifiedDateTime ge ${since.toISOString()}`, $select: 'id,subject,isCancelled,start,end,onlineMeeting,attendees', $top: '100' });
  const { value = [] } = await graph<{ value?: MEvent[] }>(access, `/me/events?${q}`);
  return value.filter((e) => !e.isCancelled && e.attendees?.length).map((e) => mMeeting(e, self));
}
export async function msBusy(access: string, from: Date, to: Date): Promise<Busy[]> {
  const q = new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $select: 'start,end,showAs,isCancelled', $top: '200' });
  const { value = [] } = await graph<{ value?: (MEvent & { showAs?: string })[] }>(access, `/me/calendarView?${q}`);
  return value.filter((e) => !e.isCancelled && e.showAs !== 'free').map((e) => ({ start: utc(e.start?.dateTime), end: utc(e.end?.dateTime) }));
}
/** Creates the event and sends the invite, with a Teams link. */
export async function msInvite(access: string, self: string, ev: NewEvent): Promise<Meeting> {
  const e = await graph<MEvent>(access, '/me/events', { method: 'POST', body: {
    subject: ev.title, body: { contentType: 'text', content: ev.description ?? '' },
    start: { dateTime: ev.start.toISOString().slice(0, 19), timeZone: 'UTC' }, end: { dateTime: ev.end.toISOString().slice(0, 19), timeZone: 'UTC' },
    attendees: [{ emailAddress: { address: ev.attendee }, type: 'required' }], isOnlineMeeting: true, onlineMeetingProvider: 'teamsForBusiness',
  } });
  return mMeeting(e, self);
}
/** Graph change notifications on the user's events; they last at most ~3 days, so renew daily. */
export async function msSubscribe(access: string, notificationUrl: string, clientState: string) {
  const expires = new Date(Date.now() + 2.5 * 86_400_000).toISOString();
  const r = await graph<{ id: string; expirationDateTime: string }>(access, '/subscriptions', { method: 'POST', body: { changeType: 'created,updated', notificationUrl, resource: 'me/events', expirationDateTime: expires, clientState } });
  return { id: r.id, expires: r.expirationDateTime };
}
export async function msRenew(access: string, id: string) {
  const expires = new Date(Date.now() + 2.5 * 86_400_000).toISOString();
  await graph(access, `/subscriptions/${id}`, { method: 'PATCH', body: { expirationDateTime: expires } });
  return { id, expires };
}

/* ---------- Free slots ---------- */

/**
 * Up to `count` open slots of `minutes`, on different working days, inside the sending window, from tomorrow on.
 * `hours` are in the user's time zone; busy blocks and returned slots are UTC instants.
 */
export function openSlots(busy: Busy[], o: { tz: string; days: number[]; startHour: number; endHour: number; minutes?: number; count?: number; from?: Date; horizonDays?: number }): Date[] {
  const minutes = o.minutes ?? 30, count = o.count ?? 3, from = o.from ?? new Date();
  const B = busy.map((b) => [new Date(b.start).getTime(), new Date(b.end).getTime()] as const);
  const free = (s: number) => !B.some(([a, b]) => s < b && s + minutes * 60_000 > a);
  // Wall-clock hour h on a given local date, as a UTC instant.
  const at = (ymd: string, h: number) => {
    const guess = new Date(`${ymd}T${String(h).padStart(2, '0')}:00:00Z`);
    const local = new Date(guess.toLocaleString('en-US', { timeZone: o.tz }));
    const asUtc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
    return new Date(guess.getTime() - (local.getTime() - asUtc.getTime()));
  };
  const out: Date[] = [];
  // Mid-morning and early afternoon first: the slots people say yes to.
  const prefer = [10, 14, 11, 15, 9, 16, 13].filter((h) => h >= o.startHour && h + minutes / 60 <= o.endHour);
  for (let d = 1; d <= (o.horizonDays ?? 10) && out.length < count; d++) {
    const day = new Date(from.getTime() + d * 86_400_000);
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: o.tz }).format(day);
    const dow = ((new Date(`${ymd}T12:00:00Z`).getUTCDay() + 6) % 7) + 1; // 1 = Monday
    if (!o.days.includes(dow)) continue;
    // Alternate morning and afternoon across days, so the offer reads like a person picked it.
    const order = out.length % 2 ? [...prefer.filter((h) => h >= 12), ...prefer.filter((h) => h < 12)] : prefer;
    const pick = order.map((h) => at(ymd, h)).find((t) => free(t.getTime()));
    if (pick) out.push(pick);
  }
  return out;
}
