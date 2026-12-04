import { describe, expect, it } from 'vitest';
import { byReason, delta, funnel, kpis, previous, steps, trend, assists, type ARow } from './analytics';

const D = (d: number, h = 10) => new Date(Date.UTC(2026, 10, d, h));
const p = { from: D(1, 0), to: D(29, 0) };
// Three companies: a funding one that replied interested to follow-up 1 (fresh news) and booked; a leader one that bounced; a funding one, no reply.
const rows: ARow = {
  opps: [
    { id: 'o1', releasedOn: D(2), subtype: 'FUNDING', seenAt: D(2, 4) },
    { id: 'o2', releasedOn: D(2), subtype: 'NEW_LEADER', seenAt: D(2, 4) },
    { id: 'o3', releasedOn: D(3), subtype: 'FUNDING', seenAt: D(3, 4) },
    { id: 'o4', releasedOn: D(4), subtype: 'FUNDING', seenAt: D(4, 4) },
  ],
  enrollments: [
    { id: 'e1', oppId: 'o1', mailboxId: 'm1', startedAt: D(2, 9) },
    { id: 'e2', oppId: 'o2', mailboxId: 'm1', startedAt: D(2, 9) },
    { id: 'e3', oppId: 'o3', mailboxId: 'm2', startedAt: D(3, 9) },
  ],
  messages: [
    { enrollmentId: 'e1', mailboxId: 'm1', dir: 'out', cls: null, at: D(2, 10), fresh: false },
    { enrollmentId: 'e1', mailboxId: 'm1', dir: 'out', cls: null, at: D(5, 10), fresh: true },
    { enrollmentId: 'e1', mailboxId: 'm1', dir: 'in', cls: 'out_of_office', at: D(5, 11), fresh: null },
    { enrollmentId: 'e1', mailboxId: 'm1', dir: 'in', cls: 'interested', at: D(6, 11), fresh: null },
    { enrollmentId: 'e2', mailboxId: 'm1', dir: 'out', cls: null, at: D(2, 10), fresh: false },
    { enrollmentId: 'e2', mailboxId: 'm1', dir: 'in', cls: 'bounce', at: D(2, 11), fresh: null },
    { enrollmentId: 'e3', mailboxId: 'm2', dir: 'out', cls: null, at: D(3, 12), fresh: false },
    { enrollmentId: 'e3', mailboxId: 'm2', dir: 'out', cls: null, at: D(6, 12), fresh: false },
  ],
  deals: [{ oppId: 'o1', stage: 'Meeting', updatedAt: D(8) }],
  tasks: [{ enrollmentId: 'e3', type: 'linkedin_invite', doneAt: D(4) }],
};

describe('analytics', () => {
  it('headline numbers leave out bounces and out-of-office replies', () => {
    const k = kpis(rows, p);
    expect(k).toMatchObject({ actioned: 3, sent: 5, delivered: 4, human: 1, positive: 1, meetings: 1, humanRate: 25, positiveRate: 25 });
    expect(k.speedHours).toBe(6); // signal seen 04:00 → first email 10:00 / 12:00 → median of 6, 6, 8
  });
  it('funnel follows the companies started in the period', () => {
    expect(funnel(rows, p).map((s) => s.n)).toEqual([4, 3, 2, 1, 1, 1, 0]);
    expect(funnel(rows, p)[5]!.ids).toEqual(['o1']); // who, for the drill-down
  });
  it('by reason, with no callout on small numbers', () => {
    const r = byReason(rows, p);
    expect(r.rows.map((x) => [x.label, x.sent, x.human, x.meetings])).toEqual([['Raised funding', 2, 1, 1], ['New leader', 1, 0, 0]]);
    expect(r.callout).toBeNull();
  });
  it('the reply goes to the email it answered; fresh-news follow-ups are split out', () => {
    const s = steps(rows, p);
    expect(s.perStep.map((x) => [x.label, x.sent, x.replies])).toEqual([['Email 1', 3, 0], ['Follow-up 1', 2, 1]]);
    expect(s.fresh).toMatchObject({ sent: 1, replies: 1, rate: 100 });
    expect(s.standard).toMatchObject({ sent: 1, replies: 0 });
  });
  it('trend in at most 7 equal stretches, first touches apart from follow-ups', () => {
    const t = trend(rows, p); // 28 days → 7 stretches of 4 days
    expect(t.unit).toBe('stretch');
    expect(t.buckets).toHaveLength(7);
    expect(t.buckets[0]).toMatchObject({ first: 3, follow: 0 });
    expect([...t.buckets[0]!.opps].sort()).toEqual(['o1', 'o2', 'o3']);
    expect(t.buckets[1]).toMatchObject({ follow: 2, replies: 1, meetings: 1 });
    const week = trend(rows, { from: D(1, 0), to: D(8, 0) });
    expect(week.unit).toBe('day');
    expect(week.buckets).toHaveLength(7);
    expect(week.buckets[1]).toMatchObject({ first: 2 });
  });
  it('won deals: count, revenue, average, and by reason', () => {
    const w = { ...rows, deals: [...rows.deals, { oppId: 'o3', stage: 'Won', updatedAt: D(20), value: 12_000 }] };
    expect(kpis(w, p)).toMatchObject({ won: 1, revenue: 12_000, avgDeal: 12_000 });
    expect(kpis(rows, p).won).toBe(0);
    expect(funnel(w, p)[6]!.n).toBe(1);
    expect(byReason(w, p).rows.find((r) => r.key === 'FUNDING')).toMatchObject({ won: 1, revenue: 12_000 });
  });
  it('assist tasks and deltas', () => {
    expect(assists(rows, p)).toMatchObject({ tasks: 1, done: 1, with: 1, withRate: 0, without: 2, withoutRate: 50 });
    expect(previous(p).to).toEqual(p.from);
    expect(delta(30, 20)).toBe(50);
    expect(delta(5, 0)).toBeNull();
  });
});
