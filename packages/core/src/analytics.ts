/**
 * Analytics, outcomes first: everything is tied to companies contacted for a buying reason, never opens.
 * Pure: rows in, numbers out. The page does the queries; tests feed rows directly.
 */
import { SUBTYPES, type Subtype } from './scoring';

export interface ARow {
  opps: { id: string; releasedOn: Date | null; subtype: string | null; seenAt: Date | null }[];
  enrollments: { id: string; oppId: string; mailboxId: string | null; startedAt: Date | null }[];
  /** Messages of the enrollments above, every date (steps and replies need the whole thread). */
  messages: { enrollmentId: string | null; mailboxId: string | null; dir: 'in' | 'out'; cls: string | null; at: Date; fresh: boolean | null }[];
  deals: { oppId: string | null; stage: string; updatedAt: Date; value?: number }[];
  tasks: { enrollmentId: string | null; type: string; doneAt: Date | null }[];
}
export interface Period { from: Date; to: Date }

const NOT_HUMAN = new Set(['bounce', 'out_of_office']);
const POSITIVE = new Set(['interested', 'meeting']);
const MEETING_STAGES = new Set(['Meeting', 'Proposal', 'Won']);
const ASSIST = new Set(['linkedin_invite', 'linkedin_message', 'call_task']);
const DAY = 86_400_000;
const inP = (d: Date | null, p: Period) => !!d && d >= p.from && d < p.to;
const pct = (a: number, b: number) => (b ? (a / b) * 100 : 0);
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

/** Per enrollment: its emails in order, replies, and what came of it. */
function threads(r: ARow) {
  const by = new Map<string, ARow['messages']>();
  for (const m of r.messages) if (m.enrollmentId) by.set(m.enrollmentId, [...(by.get(m.enrollmentId) ?? []), m]);
  const meetingOpps = new Set(r.deals.filter((d) => d.oppId && MEETING_STAGES.has(d.stage)).map((d) => d.oppId!));
  const pipelineOpps = new Set(r.deals.filter((d) => d.oppId).map((d) => d.oppId!));
  return new Map(r.enrollments.map((e) => {
    const ms = (by.get(e.id) ?? []).sort((a, b) => a.at.getTime() - b.at.getTime());
    const outs = ms.filter((m) => m.dir === 'out');
    const human = ms.filter((m) => m.dir === 'in' && !NOT_HUMAN.has(m.cls ?? ''));
    const bounced = ms.some((m) => m.dir === 'in' && m.cls === 'bounce');
    return [e.id, {
      e, outs, human, bounced,
      positive: human.some((m) => POSITIVE.has(m.cls ?? '')) || meetingOpps.has(e.oppId) || (pipelineOpps.has(e.oppId) && human.length > 0),
      meeting: meetingOpps.has(e.oppId),
    }];
  }));
}

/** The headline numbers for one period. */
export function kpis(r: ARow, p: Period) {
  const T = threads(r);
  const opp = new Map(r.opps.map((o) => [o.id, o]));
  const out = r.messages.filter((m) => m.dir === 'out' && inP(m.at, p)).length;
  const bounces = r.messages.filter((m) => m.dir === 'in' && m.cls === 'bounce' && inP(m.at, p)).length;
  const delivered = Math.max(0, out - bounces);
  const human = r.messages.filter((m) => m.dir === 'in' && !NOT_HUMAN.has(m.cls ?? '') && inP(m.at, p)).length;
  const positive = r.messages.filter((m) => m.dir === 'in' && POSITIVE.has(m.cls ?? '') && inP(m.at, p)).length;
  // shortcut: deals keep no stage history, so a meeting counts in the period its deal was last moved; add a stage log if this needs to be exact.
  const meetings = r.deals.filter((d) => MEETING_STAGES.has(d.stage) && inP(d.updatedAt, p)).length;
  const speeds: number[] = [];
  for (const t of T.values()) {
    const first = t.outs[0], seen = opp.get(t.e.oppId)?.seenAt;
    if (first && seen && inP(first.at, p)) speeds.push((first.at.getTime() - seen.getTime()) / 3_600_000);
  }
  // shortcut: like meetings, a deal counts as won in the period it was last moved (no stage history).
  const won = r.deals.filter((d) => d.stage === 'Won' && inP(d.updatedAt, p));
  const revenue = won.reduce((a, d) => a + (d.value ?? 0), 0);
  return {
    won: won.length, revenue, avgDeal: won.length ? revenue / won.length : 0,
    actioned: r.enrollments.filter((e) => inP(e.startedAt, p)).length,
    sent: out, delivered, human, positive, meetings,
    humanRate: pct(human, delivered), positiveRate: pct(positive, delivered),
    speedHours: median(speeds.filter((h) => h >= 0)),
  };
}

/** Companies whose sequence started in the period, followed to the outcome. */
function cohort(r: ARow, p: Period) {
  return [...threads(r).values()].filter((t) => inP(t.e.startedAt, p));
}

export function funnel(r: ARow, p: Period) {
  const c = cohort(r, p);
  const wonOpps = new Set(r.deals.filter((d) => d.stage === 'Won' && d.oppId).map((d) => d.oppId!));
  const sent = c.filter((t) => t.outs.length);
  const delivered = sent.filter((t) => !t.bounced);
  const step = (label: string, ids: string[]) => ({ label, n: ids.length, ids });
  const opp = (ts: typeof c) => ts.map((t) => t.e.oppId);
  return [
    step('Signals surfaced', r.opps.filter((o) => inP(o.releasedOn, p)).map((o) => o.id)),
    step('Approved and sent', opp(sent)),
    step('Delivered', opp(delivered)),
    step('Human replied', opp(delivered.filter((t) => t.human.length))),
    step('Interested', opp(delivered.filter((t) => t.positive))),
    step('Meeting booked', opp(delivered.filter((t) => t.meeting))),
    step('Won', opp(delivered.filter((t) => wonOpps.has(t.e.oppId)))),
  ];
}

/**
 * Sends, replies and meetings in at most 7 equal stretches of the period (single days for a week or less),
 * so every stretch has enough emails for its reply rate to mean something and fits a phone screen.
 */
export function trend(r: ARow, p: Period, slices = 7) {
  const span = p.to.getTime() - p.from.getTime();
  const days = Math.max(1, Math.round(span / DAY));
  const step = days <= slices ? DAY : Math.ceil(days / slices) * DAY;
  const T = threads(r);
  const firstOf = new Map([...T.values()].filter((t) => t.outs[0]).map((t) => [t.outs[0]!, t.e.oppId]));
  const buckets: { start: Date; end: Date; first: number; follow: number; replies: number; meetings: number; opps: string[] }[] = [];
  for (let t = p.from.getTime(); t < p.to.getTime(); t += step) buckets.push({ start: new Date(t), end: new Date(Math.min(t + step, p.to.getTime())), first: 0, follow: 0, replies: 0, meetings: 0, opps: [] });
  const at = (d: Date) => buckets[Math.floor((d.getTime() - p.from.getTime()) / step)];
  for (const m of r.messages) {
    if (!inP(m.at, p)) continue;
    const b = at(m.at); if (!b) continue;
    if (m.dir === 'out') { const o = firstOf.get(m); if (o) { b.first++; b.opps.push(o); } else b.follow++; }
    else if (!NOT_HUMAN.has(m.cls ?? '')) b.replies++;
  }
  for (const d of r.deals) if (MEETING_STAGES.has(d.stage) && inP(d.updatedAt, p)) { const b = at(d.updatedAt); if (b) b.meetings++; }
  return { unit: step === DAY ? 'day' as const : 'stretch' as const, buckets };
}

/** Outcomes by the buying reason that put each company on the list. */
export function byReason(r: ARow, p: Period) {
  const opp = new Map(r.opps.map((o) => [o.id, o]));
  const won = new Map(r.deals.filter((d) => d.stage === 'Won' && d.oppId).map((d) => [d.oppId!, d.value ?? 0]));
  const rows = new Map<string, { key: string; label: string; sent: number; human: number; positive: number; meetings: number; won: number; revenue: number }>();
  for (const t of cohort(r, p)) {
    if (!t.outs.length) continue;
    const k = opp.get(t.e.oppId)?.subtype ?? 'manual';
    const row = rows.get(k) ?? { key: k, label: k === 'manual' ? 'Added by you' : SUBTYPES[k as Subtype]?.label ?? k, sent: 0, human: 0, positive: 0, meetings: 0, won: 0, revenue: 0 };
    row.sent++; if (t.human.length) row.human++; if (t.positive) row.positive++; if (t.meeting) row.meetings++;
    if (won.has(t.e.oppId)) { row.won++; row.revenue += won.get(t.e.oppId)!; }
    rows.set(k, row);
  }
  const list = [...rows.values()].map((x) => ({ ...x, humanRate: pct(x.human, x.sent), positiveRate: pct(x.positive, x.sent), meetingRate: pct(x.meetings, x.sent) }))
    .sort((a, b) => b.positiveRate - a.positiveRate || b.humanRate - a.humanRate || b.sent - a.sent);
  // A callout only when both sides have enough companies to mean something.
  const MIN = 5;
  const top = list.find((x) => x.sent >= MIN && x.key !== 'manual');
  const rest = top ? list.filter((x) => x !== top) : [];
  const restSent = rest.reduce((a, x) => a + x.sent, 0), restHuman = rest.reduce((a, x) => a + x.human, 0);
  const lift = top && restSent >= MIN && restHuman ? top.humanRate / pct(restHuman, restSent) : null;
  return { rows: list, callout: top && lift && lift >= 1.3 ? { key: top.key, label: top.label, lift } : null };
}

/** Reply share by email number, and follow-ups written around fresh news against standard ones. */
export function steps(r: ARow, p: Period) {
  const per: { sent: number; replies: number }[] = [];
  const split = { fresh: { sent: 0, replies: 0 }, standard: { sent: 0, replies: 0 } };
  for (const t of cohort(r, p)) {
    const firstReply = t.human[0];
    // A reply belongs to the last email sent before it.
    const answered = firstReply ? t.outs.filter((o) => o.at <= firstReply.at).length - 1 : -1;
    t.outs.forEach((o, i) => {
      if (firstReply && o.at > firstReply.at) return;
      (per[i] ??= { sent: 0, replies: 0 }).sent++;
      if (i === answered) per[i]!.replies++;
      if (i > 0) { const s = o.fresh ? split.fresh : split.standard; s.sent++; if (i === answered) s.replies++; }
    });
  }
  return {
    perStep: per.map((s, i) => ({ label: i === 0 ? 'Email 1' : `Follow-up ${i}`, ...s, rate: pct(s.replies, s.sent) })),
    fresh: { ...split.fresh, rate: pct(split.fresh.replies, split.fresh.sent) },
    standard: { ...split.standard, rate: pct(split.standard.replies, split.standard.sent) },
  };
}

/** LinkedIn and call tasks: how many got done, and reply rate with vs without one done. */
export function assists(r: ARow, p: Period) {
  const c = cohort(r, p).filter((t) => t.outs.length);
  const ids = new Set(c.map((t) => t.e.id));
  const ts = r.tasks.filter((t) => t.enrollmentId && ids.has(t.enrollmentId) && ASSIST.has(t.type));
  const helped = new Set(ts.filter((t) => t.doneAt).map((t) => t.enrollmentId!));
  const w = c.filter((t) => helped.has(t.e.id)), wo = c.filter((t) => !helped.has(t.e.id));
  return {
    tasks: ts.length, done: ts.filter((t) => t.doneAt).length,
    withRate: pct(w.filter((t) => t.human.length).length, w.length), with: w.length,
    withoutRate: pct(wo.filter((t) => t.human.length).length, wo.length), without: wo.length,
  };
}

/** Sends and outcomes by sender mailbox (Scale: one mailbox per teammate or client). */
export function byMailbox(r: ARow, p: Period) {
  const rows = new Map<string, { sent: number; human: number; positive: number; meetings: number; companies: number }>();
  for (const t of cohort(r, p)) {
    const k = t.outs[0]?.mailboxId ?? t.e.mailboxId;
    if (!k) continue;
    const x = rows.get(k) ?? { sent: 0, human: 0, positive: 0, meetings: 0, companies: 0 };
    x.companies++; x.sent += t.outs.length; if (t.human.length) x.human++; if (t.positive) x.positive++; if (t.meeting) x.meetings++;
    rows.set(k, x);
  }
  return new Map([...rows].map(([k, x]) => [k, { ...x, humanRate: pct(x.human, x.companies) }]));
}

/** The same length of time just before the period, for the deltas. */
export const previous = (p: Period): Period => ({ from: new Date(2 * p.from.getTime() - p.to.getTime()), to: p.from });
export const delta = (now: number | null, before: number | null) => (now === null || before === null || before === 0 ? null : ((now - before) / before) * 100);
