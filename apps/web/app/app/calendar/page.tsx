import { and, asc, companies, contacts, db, desc, enrollments, eq, gte, inArray, isNull, lt, meetings, messages, opportunities, signals, tasks } from '@/lib/db';
import { SUBTYPES, type Subtype } from '@frithly/core';
import { requireWorkspace } from '@/lib/auth';
import { tzOf } from '@/lib/ctx';
import { busyBlocks, calendarOf } from '@/lib/calendar';
import { CalendarView, type CalItem, type Brief } from './view';

const DAY = 86_400_000;
const ASSIST = ['linkedin_invite', 'linkedin_message', 'call_task'];

/** Midnight of a local date (YYYY-MM-DD) in `tz`, as an instant. */
function localMidnight(ymd: string, tz: string) {
  const guess = new Date(`${ymd}T00:00:00Z`);
  const local = new Date(guess.toLocaleString('en-US', { timeZone: tz })), asUtc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() - (local.getTime() - asUtc.getTime()));
}
const ymdIn = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);

export default async function Calendar({ searchParams }: { searchParams: Promise<{ v?: string; w?: string; busy?: string; m?: string }> }) {
  const { ws } = await requireWorkspace();
  const sp = await searchParams;
  const tz = tzOf(ws);
  const view = sp.v === 'week' ? 'week' : 'agenda';
  const weekOff = Math.max(-26, Math.min(26, Number(sp.w) || 0));
  const today = ymdIn(new Date(), tz);
  const todayStart = localMidnight(today, tz);
  // Agenda: today and the next 13 days. Week: Monday to Sunday of the chosen week (working days shown).
  const dow = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const monday = ymdIn(new Date(new Date(`${today}T12:00:00Z`).getTime() + (weekOff * 7 - dow) * DAY), tz);
  const from = view === 'week' ? localMidnight(monday, tz) : todayStart;
  const to = new Date(from.getTime() + (view === 'week' ? 7 : 14) * DAY + 2 * 3_600_000);

  const [mts, tks, fus, waiting] = await Promise.all([
    db.select({ m: meetings, o: opportunities, c: companies, ct: contacts, s: signals }).from(meetings)
      .innerJoin(opportunities, eq(opportunities.id, meetings.opportunityId)).innerJoin(companies, eq(companies.id, opportunities.companyId))
      .leftJoin(contacts, eq(contacts.id, opportunities.contactId)).leftJoin(signals, eq(signals.id, opportunities.signalId))
      .where(and(eq(meetings.workspaceId, ws.id), gte(meetings.startsAt, from), lt(meetings.startsAt, to))).orderBy(asc(meetings.startsAt)),
    db.select({ t: tasks, c: companies.name }).from(tasks).leftJoin(opportunities, eq(opportunities.id, tasks.opportunityId)).leftJoin(companies, eq(companies.id, opportunities.companyId))
      .where(and(eq(tasks.workspaceId, ws.id), inArray(tasks.type, ASSIST), isNull(tasks.doneAt), lt(tasks.dueAt, to))).orderBy(asc(tasks.dueAt)).limit(200),
    db.select({ e: enrollments, c: companies.name, ct: contacts.name }).from(enrollments).innerJoin(opportunities, eq(opportunities.id, enrollments.opportunityId))
      .innerJoin(companies, eq(companies.id, opportunities.companyId)).leftJoin(contacts, eq(contacts.id, opportunities.contactId))
      .where(and(eq(enrollments.workspaceId, ws.id), eq(enrollments.status, 'active'), gte(enrollments.nextRunAt, from), lt(enrollments.nextRunAt, to))).orderBy(asc(enrollments.nextRunAt)).limit(300),
    // Past meetings still waiting for an outcome (last 14 days), so none is forgotten.
    db.select({ m: meetings, o: opportunities, c: companies, ct: contacts, s: signals }).from(meetings)
      .innerJoin(opportunities, eq(opportunities.id, meetings.opportunityId)).innerJoin(companies, eq(companies.id, opportunities.companyId))
      .leftJoin(contacts, eq(contacts.id, opportunities.contactId)).leftJoin(signals, eq(signals.id, opportunities.signalId))
      .where(and(eq(meetings.workspaceId, ws.id), isNull(meetings.outcome), gte(meetings.startsAt, new Date(Date.now() - 14 * DAY)), lt(meetings.startsAt, new Date()))).orderBy(desc(meetings.startsAt)).limit(20),
  ]);

  // The latest reply from each meeting's company, for the brief.
  const all = [...mts, ...waiting];
  const oppIds = [...new Set(all.map((x) => x.o.id))];
  const replies = oppIds.length ? await db.select({ oppId: enrollments.opportunityId, body: messages.body, cls: messages.classification, at: messages.at }).from(messages)
    .innerJoin(enrollments, eq(enrollments.id, messages.enrollmentId))
    .where(and(inArray(enrollments.opportunityId, oppIds), eq(messages.direction, 'in'))).orderBy(desc(messages.at)) : [];
  const lastReply = new Map<string, (typeof replies)[number]>();
  for (const r of replies) if (!['bounce', 'out_of_office'].includes(r.cls ?? '') && !lastReply.has(r.oppId)) lastReply.set(r.oppId, r);

  const brief = (x: (typeof all)[number]): Brief => {
    const r = lastReply.get(x.o.id);
    return {
      id: x.m.id, title: x.m.title, start: x.m.startsAt.toISOString(), end: x.m.endsAt?.toISOString() ?? null, join: x.m.joinUrl, outcome: x.m.outcome, provider: x.m.provider,
      oppId: x.o.id, company: x.c.name, domain: x.c.domain, industry: x.c.industry, size: x.c.size, country: x.c.country,
      person: x.ct?.name ?? x.m.attendee ?? null, role: x.ct?.role ?? null, email: x.ct?.email ?? x.m.attendee ?? null,
      signal: x.s ? { label: SUBTYPES[x.s.subtype as Subtype]?.label ?? x.s.label, evidence: x.s.evidence ?? x.s.detail ?? '', at: (x.s.eventDate ?? x.s.seenAt).toISOString(), url: x.s.url } : null,
      whyNow: x.o.whyNow, combo: x.o.combo,
      reply: r ? { text: r.body.split(/\n\s*(?:>|On .+wrote:)/)[0]!.trim().slice(0, 280), cls: r.cls, at: r.at.toISOString() } : null,
    };
  };
  const items: CalItem[] = [
    ...mts.map((x): CalItem => ({ kind: 'meeting', at: x.m.startsAt.toISOString(), brief: brief(x) })),
    // Overdue tasks sit on today, so they stay in sight.
    ...tks.map((x): CalItem => ({ kind: 'task', at: (x.t.dueAt < todayStart && view === 'agenda' ? todayStart : x.t.dueAt).toISOString(), id: x.t.id, type: x.t.type, title: x.t.title, company: x.c, overdue: x.t.dueAt < todayStart })),
    ...fus.map((x): CalItem => ({ kind: 'followup', at: x.e.nextRunAt!.toISOString(), id: x.e.id, step: x.e.stepIndex + 1, company: x.c, person: x.ct })),
  ];
  const cal = calendarOf(ws);
  const i = ws.integrations ?? {};
  const busy = sp.busy === '1' && cal ? await busyBlocks(ws, from, to) : null;
  const s = ws.sending;

  return <CalendarView
    view={view} weekOff={weekOff} tz={tz} from={from.toISOString()} days={view === 'week' ? 7 : 14} today={today}
    workDays={s?.days?.length ? s.days : [1, 2, 3, 4, 5]}
    items={items} waiting={waiting.filter((x) => !mts.some((y) => y.m.id === x.m.id)).map(brief)}
    busy={busy?.map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() })) ?? null} busyOn={sp.busy === '1'} busyFailed={sp.busy === '1' && !!cal && !busy}
    connection={cal ? { kind: cal.kind, account: cal.account, checkedAt: (cal.kind === 'google' ? i.google?.checkedAt : i.microsoft?.checkedAt) ?? null }
      // Booking pages only (no calendar): meetings still sync, busy times and invites need a calendar.
      : i.calcom && !i.calcom.lastError ? { kind: 'calcom', account: i.calcom.account, checkedAt: i.calcom.checkedAt ?? null }
      : i.calendly && !i.calendly.lastError ? { kind: 'calendly', account: i.calendly.account, checkedAt: null } : null}
    bookingLink={i.bookingLink ?? null} selected={sp.m ?? null}
  />;
}
