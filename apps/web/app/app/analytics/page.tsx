import { and, companies, count, credits, db, deals, enrollments, eq, gte, inArray, isNotNull, isNull, like, lt, mailboxes, messages, monthKey, opportunities, signals, sql, tasks, usage } from '@/lib/db';
import { PLANS, assists, byMailbox, byReason, dailyCap, delta, funnel, kpis, mailboxCap, nofitSwapCap, planLimits, previous, steps, trend, type ARow } from '@frithly/core';
import { creditsLeft, planKey, todayIn, tzOf } from '@/lib/ctx';
import { requireWorkspace } from '@/lib/auth';
import { AnalyticsView, type Range } from './view';

const DAY = 86_400_000;

function period(sp: { p?: string; from?: string; to?: string }): { range: Range; from: Date; to: Date; label: string } {
  const now = new Date();
  const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const tomorrow = new Date(startOfDay(now).getTime() + DAY);
  if (sp.p === 'mtd') return { range: 'mtd', from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), to: tomorrow, label: 'This month' };
  if (sp.p === 'qtd') return { range: 'qtd', from: new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1)), to: tomorrow, label: 'Quarter to date' };
  if (sp.p === 'custom' && sp.from && sp.to) {
    const f = new Date(`${sp.from}T00:00:00Z`), t = new Date(new Date(`${sp.to}T00:00:00Z`).getTime() + DAY);
    // Up to a year, never in the future, never backwards.
    if (!isNaN(+f) && !isNaN(+t) && f < t && t.getTime() - f.getTime() <= 366 * DAY) return { range: 'custom', from: f, to: t > tomorrow ? tomorrow : t, label: `${sp.from} to ${sp.to}` };
  }
  const days = sp.p === '7' ? 7 : 30;
  return { range: String(days) as Range, from: new Date(tomorrow.getTime() - days * DAY), to: tomorrow, label: `Last ${days} days` };
}

export default async function Analytics({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string; mb?: string }> }) {
  const { ws } = await requireWorkspace();
  const sp = await searchParams;
  const level = PLANS[planKey(ws)].analytics; // basic | standard | full | team
  const P = period(sp);
  const prev = previous(P);
  const mbs = await db.select().from(mailboxes).where(eq(mailboxes.workspaceId, ws.id));
  // Pro and Scale can look at one sender at a time.
  const mbFilter = level === 'full' || level === 'team' ? mbs.find((m) => m.id === sp.mb)?.id ?? null : null;

  // Sequences started from 90 days before the comparison period: enough to see every email and reply in both periods.
  const horizon = new Date(prev.from.getTime() - 90 * DAY);
  const enr = await db.select({ id: enrollments.id, oppId: enrollments.opportunityId, mailboxId: enrollments.mailboxId, startedAt: enrollments.startedAt }).from(enrollments)
    .where(and(eq(enrollments.workspaceId, ws.id), isNotNull(enrollments.startedAt), gte(enrollments.startedAt, horizon), mbFilter ? eq(enrollments.mailboxId, mbFilter) : undefined));
  const eIds = enr.map((e) => e.id);
  const [msgs, opps, dls, tks] = await Promise.all([
    eIds.length ? db.select({ enrollmentId: messages.enrollmentId, mailboxId: messages.mailboxId, dir: messages.direction, cls: messages.classification, at: messages.at, fresh: messages.fresh }).from(messages).where(inArray(messages.enrollmentId, eIds)) : [],
    db.select({ id: opportunities.id, releasedOn: opportunities.releasedOn, subtype: signals.subtype, seenAt: signals.seenAt }).from(opportunities).leftJoin(signals, eq(signals.id, opportunities.signalId))
      .where(and(eq(opportunities.workspaceId, ws.id), isNotNull(opportunities.releasedOn), gte(opportunities.releasedOn, horizon.toISOString().slice(0, 10)))),
    db.select({ oppId: deals.opportunityId, stage: deals.stage, updatedAt: deals.updatedAt, value: deals.valueUsd }).from(deals).where(and(eq(deals.workspaceId, ws.id), gte(deals.updatedAt, prev.from))),
    eIds.length ? db.select({ enrollmentId: tasks.enrollmentId, type: tasks.type, doneAt: tasks.doneAt }).from(tasks).where(inArray(tasks.enrollmentId, eIds)) : [],
  ]);
  const enrOpps = new Set(enr.map((e) => e.oppId));
  const rows: ARow = {
    // With a sender filter, only that sender's companies (signals surfaced aren't per sender, so they stay whole).
    opps: opps.map((o) => ({ ...o, releasedOn: o.releasedOn ? new Date(`${o.releasedOn}T12:00:00Z`) : null })),
    enrollments: enr,
    messages: msgs.map((m) => ({ ...m, dir: m.dir as 'in' | 'out' })),
    deals: mbFilter ? dls.filter((d) => d.oppId && enrOpps.has(d.oppId)) : dls,
    tasks: tks,
  };

  const k = kpis(rows, P), kp = kpis(rows, prev);
  const F = funnel(rows, P), T = trend(rows, P);
  // Names for the drill-down lists (companies behind a funnel stage or a stretch of the chart).
  const ids = [...new Set([...F.flatMap((s) => s.ids), ...T.buckets.flatMap((b) => b.opps)])];
  const who: Record<string, { name: string; domain: string }> = {};
  for (let i = 0; i < ids.length; i += 1000) {
    const part = await db.select({ id: opportunities.id, name: companies.name, domain: companies.domain }).from(opportunities)
      .innerJoin(companies, eq(companies.id, opportunities.companyId)).where(inArray(opportunities.id, ids.slice(i, i + 1000)));
    for (const x of part) who[x.id] = { name: x.name, domain: x.domain };
  }
  const reasons = byReason(rows, P);

  /* Mailbox health and quota: always current, never filtered. */
  const today = todayIn(tzOf(ws));
  const [mbStats, [refunds], [u], cr, [swaps], [pending]] = await Promise.all([
    db.select({
      id: messages.mailboxId,
      sent7: sql<number>`count(*) filter (where ${messages.direction} = 'out' and ${messages.at} >= now() - interval '7 days')::int`,
      bounce7: sql<number>`count(*) filter (where ${messages.classification} = 'bounce' and ${messages.at} >= now() - interval '7 days')::int`,
      sent30: sql<number>`count(*) filter (where ${messages.direction} = 'out')::int`,
      bounce30: sql<number>`count(*) filter (where ${messages.classification} = 'bounce')::int`,
      optout30: sql<number>`count(*) filter (where ${messages.classification} = 'optout')::int`,
      human30: sql<number>`count(*) filter (where ${messages.direction} = 'in' and coalesce(${messages.classification}, '') not in ('bounce', 'out_of_office'))::int`,
    }).from(messages).where(and(eq(messages.workspaceId, ws.id), gte(messages.at, new Date(Date.now() - 30 * DAY)))).groupBy(messages.mailboxId),
    db.select({ n: count() }).from(credits).where(and(eq(credits.workspaceId, ws.id), like(credits.reason, 'Email bounced%'), gte(credits.at, P.from), lt(credits.at, P.to))),
    db.select().from(usage).where(and(eq(usage.workspaceId, ws.id), eq(usage.month, monthKey()))),
    creditsLeft(ws),
    db.select({ n: count() }).from(opportunities).where(and(eq(opportunities.workspaceId, ws.id), eq(opportunities.status, 'nofit'), isNotNull(opportunities.releasedOn),
      gte(opportunities.actedAt, ws.plan === 'trial' ? ws.createdAt : new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1))))),
    db.select({ n: count() }).from(tasks).where(and(eq(tasks.workspaceId, ws.id), eq(tasks.type, 'review'), isNull(tasks.doneAt))),
  ]);
  const lim = planLimits(planKey(ws), ws.addons);
  const teams = level === 'team' ? byMailbox(rows, P) : null;
  const health = mbs.map((m) => {
    const st = mbStats.find((x) => x.id === m.id);
    const day = Math.floor((Date.now() - m.warmupStartedAt.getTime()) / DAY) + 1;
    const cap = mailboxCap(day, m.capMax, m.dns);
    const delivered30 = Math.max(0, (st?.sent30 ?? 0) - (st?.bounce30 ?? 0));
    return {
      id: m.id, email: m.email, day, cap, ramp: dailyCap(day, m.capMax), max: m.capMax,
      used: m.sentDay === today ? m.sentToday : 0,
      bounce: st?.sent7 ? (st.bounce7 / st.sent7) * 100 : null, sent7: st?.sent7 ?? 0,
      optout: delivered30 ? ((st?.optout30 ?? 0) / delivered30) * 100 : null,
      reply: delivered30 ? ((st?.human30 ?? 0) / delivered30) * 100 : null,
      status: m.status !== 'active' ? (m.lastError?.startsWith('Paused automatically') ? 'Auto-paused' : 'Paused') : cap === 0 ? 'On hold: domain setup' : m.lastError ? 'Connection problem' : 'Active',
      dns: m.dns ? { spf: m.dns.spf, dkim: m.dns.dkim, dmarc: m.dns.dmarc } : null,
      polled: m.lastPolledAt?.toISOString() ?? null,
      team: teams?.get(m.id) ?? null,
    };
  });

  return <AnalyticsView
    level={level} range={P.range} label={P.label} from={P.from.toISOString().slice(0, 10)} to={new Date(P.to.getTime() - DAY).toISOString().slice(0, 10)}
    mailboxes={level === 'full' || level === 'team' ? mbs.map((m) => ({ id: m.id, email: m.email })) : null} mb={mbFilter}
    kpi={{ ...k, d: level === 'basic' ? null : {
      actioned: delta(k.actioned, kp.actioned), humanRate: delta(k.humanRate, kp.humanRate), positiveRate: delta(k.positiveRate, kp.positiveRate),
      meetings: delta(k.meetings, kp.meetings), speedHours: delta(k.speedHours, kp.speedHours), revenue: delta(k.revenue, kp.revenue),
    } }}
    trend={{ unit: T.unit, buckets: T.buckets.map((b) => ({ ...b, start: b.start.toISOString(), end: b.end.toISOString() })) }}
    funnel={F} funnelPrev={level === 'basic' ? null : funnel(rows, prev).map(({ label, n }) => ({ label, n, ids: [] }))} who={who}
    reasons={level === 'full' || level === 'team' ? reasons : null}
    reasonTeaser={level === 'standard' ? reasons.rows.length : null}
    tuned={{ boosted: ws.prefs?.boosted ?? [], muted: ws.prefs?.unwatched ?? [] }}
    steps={level === 'basic' ? null : (() => { const s = steps(rows, P); return level === 'standard' ? { ...s, fresh: null, standard: null } : s; })()}
    assists={level === 'basic' ? null : assists(rows, P)}
    health={health} refunds={refunds?.n ?? 0}
    quota={{ used: u?.opportunities ?? 0, month: lim.month, monthly: cr.monthly, monthlyTotal: cr.total, packs: cr.packs, swaps: swaps?.n ?? 0, swapCap: nofitSwapCap(planKey(ws), ws.addons) }}
    pending={pending?.n ?? 0}
  />;
}
