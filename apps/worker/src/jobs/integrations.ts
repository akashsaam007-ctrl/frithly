/**
 * Every few minutes, per workspace:
 *  1. Calendars: a Calendly booking, or a Google or Outlook invite with a contact (or someone at their company),
 *     is saved as a meeting, moves the company to Meeting, stops its sequence, adds the deal and a task.
 *     Google and Outlook also push changes the moment they happen (calendarSync); this run is the fallback.
 *  2. Events: new replies, meetings, wins and losses go to Slack and/or Zapier, each once per hook.
 */
import { and, companies, contacts, db, deals, desc, enrollments, eq, eventLog, inArray, isNotNull, meetings, messages, opportunities, sql, tasks, workspaces, type WorkspaceIntegrations } from '@frithly/db';
import { PERSONAL_DOMAINS, decrypt, encrypt, signId, token } from '@frithly/core';
import { CrmError, calcomHook, calcomMeetings, calendlyMeetings, googleMeetings, googleUnwatch, googleWatch, msAccess, msMeetings, msRenew, msSubscribe, slackPost, zapierPost, type Meeting } from '@frithly/engine';
import { log } from '../lib';

const APP_URL = process.env.APP_URL ?? 'http://localhost:3000';
const CONTACTED = ['approved', 'sequencing', 'replied'] as const;
const PER_RUN = 30;
type WS = typeof workspaces.$inferSelect;
type Svc = 'slack' | 'zapier' | 'calendly' | 'calcom' | 'google' | 'microsoft';

/** Merge into the stored settings, so a change made meanwhile on the Integrations page isn't overwritten. */
const patch = (wsId: string, svc: Svc, p: Record<string, unknown>) =>
  db.update(workspaces).set({ integrations: sql`jsonb_set(coalesce(${workspaces.integrations}, '{}'::jsonb), ${`{${svc}}`}::text[], coalesce(${workspaces.integrations} -> ${svc}, '{}'::jsonb) || ${JSON.stringify(p)}::jsonb)` }).where(and(eq(workspaces.id, wsId), sql`${workspaces.integrations} ? ${svc}`));

/** Claims a key; true only the first time, so two runs never act twice. */
const claim = async (wsId: string, key: string) => (await db.insert(eventLog).values({ workspaceId: wsId, key }).onConflictDoNothing().returning()).length > 0;

const failed = async (wsId: string, svc: Svc, e: unknown) => {
  const auth = e instanceof CrmError && e.auth;
  const msg = auth ? (svc === 'slack' || svc === 'zapier' ? 'The link stopped working (it was probably deleted). Paste a new one.' : 'Access was removed. Connect it again.') : (e as Error).message.slice(0, 200);
  await patch(wsId, svc, { lastError: msg });
  log('integrations', `${svc} failed`, { workspace: wsId, error: (e as Error).message.slice(0, 200) });
};

export async function integrationsAll() {
  for (const ws of await db.select().from(workspaces).where(isNotNull(workspaces.integrations))) {
    const i = ws.integrations!;
    if (i.calendly && !i.calendly.lastError) await calendars(ws, 'calendly', () => calendlyMeetings(decrypt(i.calendly!.enc), i.calendly!.user));
    await calendarSync(ws);
    await pushChannels(ws).catch((e) => log('integrations', 'push channel failed', { workspace: ws.id, error: (e as Error).message.slice(0, 200) }));
    await sendEvents(ws, i);
  }
}

/** Google and Outlook: read what changed since the last check. Run every few minutes, and at once when a calendar pushes a change. */
export async function calendarSync(ws: WS) {
  const i = ws.integrations ?? {};
  if (i.google && !i.google.lastError) {
    const since = new Date(i.google.checkedAt ?? i.google.addedAt), started = new Date();
    if (await calendars(ws, 'google', () => googleMeetings(decrypt(i.google!.enc), new Date(since.getTime() - 10 * 60_000)))) await patch(ws.id, 'google', { checkedAt: started.toISOString() });
  }
  if (i.calcom && !i.calcom.lastError) {
    const since = new Date(i.calcom.checkedAt ?? i.calcom.addedAt), started = new Date();
    if (await calendars(ws, 'calcom', () => calcomMeetings(decrypt(i.calcom!.enc), new Date(since.getTime() - 10 * 60_000)))) await patch(ws.id, 'calcom', { checkedAt: started.toISOString() });
  }
  if (i.microsoft && !i.microsoft.lastError) {
    const since = new Date(i.microsoft.checkedAt ?? i.microsoft.addedAt), started = new Date();
    const ok = await calendars(ws, 'microsoft', async () => {
      const t = await msAccess(decrypt(i.microsoft!.enc));
      // Microsoft rotates refresh tokens: keep the new one, or the next run can't sign in.
      if (t.refresh) await patch(ws.id, 'microsoft', { enc: encrypt(t.refresh) });
      return msMeetings(t.access, i.microsoft!.account, new Date(since.getTime() - 10 * 60_000));
    });
    if (ok) await patch(ws.id, 'microsoft', { checkedAt: started.toISOString() });
  }
}

/** Keep the push channels alive (Google: 7 days, Microsoft: about 3), renewing a day early. Needs a public https APP_URL. */
async function pushChannels(ws: WS) {
  if (!APP_URL.startsWith('https://')) return;
  const i = ws.integrations ?? {};
  const soon = (iso?: string) => !iso || new Date(iso).getTime() < Date.now() + 86_400_000;
  if (i.google && !i.google.lastError && soon(i.google.watch?.expires)) {
    const refresh = decrypt(i.google.enc);
    const w = await googleWatch(refresh, `${APP_URL}/api/calendar/google/push`, `fr-${token(12)}`, signId('cal', ws.id));
    if (i.google.watch) await googleUnwatch(refresh, i.google.watch.id, i.google.watch.resourceId);
    await patch(ws.id, 'google', { watch: w });
  }
  // Cal.com webhooks don't expire: create one once.
  if (i.calcom && !i.calcom.lastError && !i.calcom.hook) {
    const secret = token(24);
    // If Cal.com won't take a webhook (plan, permissions), stay on the 5-minute check and don't ask again.
    const id = await calcomHook(decrypt(i.calcom.enc), `${APP_URL}/api/calendar/calcom/push?w=${encodeURIComponent(signId('cal', ws.id))}`, secret).catch(() => 'polling');
    await patch(ws.id, 'calcom', { hook: id, ...(id !== 'polling' ? { hookSecret: encrypt(secret) } : {}) });
  }
  if (i.microsoft && !i.microsoft.lastError && soon(i.microsoft.sub?.expires)) {
    const t = await msAccess(decrypt(i.microsoft.enc));
    if (t.refresh) await patch(ws.id, 'microsoft', { enc: encrypt(t.refresh) });
    const sub = i.microsoft.sub ? await msRenew(t.access, i.microsoft.sub.id).catch(() => null) : null;
    await patch(ws.id, 'microsoft', { sub: sub ?? await msSubscribe(t.access, `${APP_URL}/api/calendar/microsoft/push`, signId('cal', ws.id)) });
  }
}

/** A pushed change: sync that workspace now. */
export async function calendarPush(wsId: string) {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, wsId));
  if (ws) await calendarSync(ws);
}

/* ---------- Calendars ---------- */

const VIA = { calendly: 'Calendly', calcom: 'Cal.com', google: 'Google Calendar', microsoft: 'Outlook' } as const;

export async function calendars(ws: WS, svc: 'calendly' | 'calcom' | 'google' | 'microsoft', read: () => Promise<Meeting[]>) {
  let list: Meeting[];
  try { list = await read(); } catch (e) { await failed(ws.id, svc, e); return false; }
  for (const m of list) {
    const opp = await matchOpportunity(ws.id, m.emails);
    if (!opp) continue; // not a prospect: nothing about it is kept
    await saveMeeting(ws.id, opp.o.id, svc, m, opp.ct?.email ?? m.emails[0] ?? null);
    if (await claim(ws.id, `cal:${svc}:${m.id}`)) await markMeeting(ws.id, opp, m, VIA[svc]);
  }
  if (ws.integrations?.[svc]?.lastError !== undefined) await patch(ws.id, svc, { lastError: null });
  return true;
}

/** Kept current on every sight, so a moved meeting shows its new time and link. */
export async function saveMeeting(wsId: string, oppId: string, provider: string, m: Meeting, attendee: string | null) {
  if (!m.start) return;
  const row = { title: m.title.slice(0, 200), startsAt: new Date(m.start), endsAt: m.end ? new Date(m.end) : null, joinUrl: m.join ?? null, attendee };
  await db.insert(meetings).values({ workspaceId: wsId, opportunityId: oppId, provider, extId: m.id, ...row })
    .onConflictDoUpdate({ target: [meetings.workspaceId, meetings.provider, meetings.extId], set: row });
}

/** The contacted company this meeting is with: an exact contact email first, else a work domain we're talking to. */
async function matchOpportunity(wsId: string, emails: string[]) {
  const base = db.select({ o: opportunities, c: companies, ct: contacts }).from(opportunities)
    .innerJoin(companies, eq(companies.id, opportunities.companyId)).leftJoin(contacts, eq(contacts.id, opportunities.contactId));
  // Meetings already marked still match, so a moved meeting is updated.
  const inPlay = and(eq(opportunities.workspaceId, wsId), inArray(opportunities.status, [...CONTACTED, 'meeting']));
  if (!emails.length) return null;
  const [byEmail] = await base.where(and(inPlay, inArray(contacts.email, emails))).limit(1);
  if (byEmail) return byEmail;
  const domains = [...new Set(emails.map((e) => e.split('@')[1]).filter((d) => d && !PERSONAL_DOMAINS.has(d)))];
  if (!domains.length) return null;
  const [byDomain] = await base.where(and(inPlay, inArray(companies.domain, domains))).limit(1);
  return byDomain ?? null;
}

async function markMeeting(wsId: string, x: NonNullable<Awaited<ReturnType<typeof matchOpportunity>>>, m: Meeting, via: string) {
  const when = m.start ? new Date(m.start).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC' : 'soon';
  await db.update(opportunities).set({ status: 'meeting' }).where(eq(opportunities.id, x.o.id));
  await db.update(enrollments).set({ status: 'stopped', stoppedReason: 'meeting booked', nextRunAt: null }).where(and(eq(enrollments.opportunityId, x.o.id), inArray(enrollments.status, ['active', 'paused', 'waiting_mailbox'])));
  await db.insert(deals).values({ workspaceId: wsId, companyId: x.c.id, opportunityId: x.o.id, stage: 'Meeting', note: `Booked via ${via}` })
    .onConflictDoUpdate({ target: [deals.workspaceId, deals.companyId], set: { stage: 'Meeting', updatedAt: new Date() } });
  await db.insert(tasks).values({ workspaceId: wsId, opportunityId: x.o.id, type: 'custom', title: `Meeting with ${x.ct?.name ?? x.c.name}: ${when}`, note: `“${m.title}”, found on ${via}. The sequence was stopped.`, ...(m.start ? { dueAt: new Date(m.start) } : {}) });
  log('integrations', 'meeting found', { workspace: wsId, via });
}

/* ---------- Slack and Zapier ---------- */

type Ev = 'reply' | 'meeting' | 'won' | 'lost';
const EV: Record<string, Ev> = { replied: 'reply', meeting: 'meeting', won: 'won', lost: 'lost' };
/** Slack is for good news only; Zapier gets everything. */
const SLACK_REPLIES = ['interested', 'meeting', 'referral', 'question'];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function sendEvents(ws: WS, i: WorkspaceIntegrations) {
  const hooks = (['slack', 'zapier'] as const).filter((h) => i[h] && !i[h]!.lastError);
  if (!hooks.length) return;
  const rows = await db.select({ o: opportunities, c: companies, ct: contacts }).from(opportunities)
    .innerJoin(companies, eq(companies.id, opportunities.companyId)).leftJoin(contacts, eq(contacts.id, opportunities.contactId))
    .where(and(eq(opportunities.workspaceId, ws.id), inArray(opportunities.status, ['replied', 'meeting', 'won', 'lost'])));
  const done = new Set((await db.select({ key: eventLog.key }).from(eventLog).where(and(eq(eventLog.workspaceId, ws.id), sql`${eventLog.key} like 'hook:%'`))).map((r) => r.key));
  for (const hook of hooks) {
    let sent = 0;
    for (const { o, c, ct } of rows) {
      const key = `hook:${hook}:${o.id}:${o.status}`;
      if (done.has(key) || sent >= PER_RUN) continue;
      const ev = EV[o.status];
      const [reply] = ev === 'reply' ? await db.select({ m: messages }).from(messages).innerJoin(enrollments, eq(enrollments.id, messages.enrollmentId))
        .where(and(eq(enrollments.opportunityId, o.id), eq(messages.direction, 'in'))).orderBy(desc(messages.at)).limit(1) : [];
      const cls = reply?.m.classification ?? null;
      const who = ct?.name ?? 'Someone';
      const link = `${APP_URL}/app/${ev === 'reply' ? 'inbox' : 'deals'}`;
      try {
        if (hook === 'slack') {
          // Not-interested replies and losses are still recorded, just not posted.
          if ((ev === 'reply' && SLACK_REPLIES.includes(cls ?? '')) || ev === 'meeting' || ev === 'won') {
            const line = ev === 'reply' ? `*${esc(who)}* at *${esc(c.name)}* replied: “${esc(firstLines(reply?.m.body ?? ''))}”`
              : ev === 'meeting' ? `Meeting booked with *${esc(who)}* at *${esc(c.name)}*` : `Won: *${esc(c.name)}*`;
            await slackPost(decrypt(i.slack!.enc), `${line}  <${link}|Open in Frithly>`);
          }
        } else {
          await zapierPost(decrypt(i.zapier!.enc), {
            event: ev, at: new Date().toISOString(), link,
            company: { name: c.name, domain: c.domain },
            person: ct ? { name: ct.name, email: ct.email, title: ct.role } : null,
            reply: reply ? { type: cls, text: reply.m.body.slice(0, 2000), at: reply.m.at.toISOString() } : null,
          });
        }
        await claim(ws.id, key);
        sent++;
      } catch (e) {
        await failed(ws.id, hook, e);
        break;
      }
    }
  }
}

/** The new part of a reply: up to the quoted thread, two lines, 200 characters. */
export const firstLines = (body: string) => body.split(/\n\s*(?:>|On .+wrote:)/)[0].trim().split('\n').filter(Boolean).slice(0, 2).join(' ').slice(0, 200);
