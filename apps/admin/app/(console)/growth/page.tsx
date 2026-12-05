import Link from 'next/link';
import { PLANS, healthScore, trialStatus, upgradeSignal, usageChange, views7 } from '@frithly/core';
import { activity, count, countDistinct, db, desc, gte, sql, workspaceFacts } from '@/lib/db';
import { mrrOf } from '@/lib/data';
import { PLAN_NAME, ago, usd } from '@/lib/fmt';
import { Flash } from '@/components/flash';

/** Who to talk to today: trials about to buy or slipping, customers ready for more, and how the app is being used. */
export default async function Growth({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const d7 = new Date(Date.now() - 7 * 86_400_000), d14 = new Date(Date.now() - 14 * 86_400_000);
  // shortcut: computes facts for every workspace per page load; cache it (or move to the worker) past a few thousand.
  const [facts, pages, dau] = await Promise.all([
    workspaceFacts(db),
    db.select({ path: activity.path, n: count(), ws: countDistinct(activity.workspaceId) }).from(activity).where(gte(activity.at, d7)).groupBy(activity.path).orderBy(desc(count())).limit(12),
    db.select({ day: sql<string>`to_char(${activity.at} at time zone 'UTC', 'MM-DD')`, ws: countDistinct(activity.workspaceId) }).from(activity).where(gte(activity.at, d14)).groupBy(sql`1`).orderBy(sql`1`),
  ]);
  const live = facts.filter((f) => !f.suspended);
  const trials = live.map((f) => ({ f, t: trialStatus(f)! })).filter((x) => x.t);
  const hot = trials.filter((x) => x.t.stage === 'hot').sort((a, b) => a.t.daysLeft - b.t.daysLeft);
  const risk = trials.filter((x) => x.t.stage === 'risk').sort((a, b) => a.t.daysLeft - b.t.daysLeft);
  const ups = live.map((f) => ({ f, u: upgradeSignal(f)! })).filter((x) => x.u).sort((a, b) => b.u.strength - a.u.strength);
  const quiet = live.filter((f) => f.paying).map((f) => ({ f, h: healthScore(f) })).filter((x) => x.h.band !== 'healthy').sort((a, b) => a.h.score - b.h.score);
  const changes = live.map((f) => ({ f, c: usageChange(f)! })).filter((x) => x.c);
  const billing = live.filter((f) => f.billingViews14).sort((a, b) => (b.lastBillingView?.getTime() ?? 0) - (a.lastBillingView?.getTime() ?? 0));
  const seenToday = live.filter((f) => f.lastSeen && Date.now() - f.lastSeen.getTime() < 86_400_000).length;
  const seen7 = live.filter((f) => f.lastSeen && f.lastSeen >= d7).length;
  // Always 14 slots, so a quiet day shows as a gap rather than stretching the others.
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(5, 10));
  const daily = days.map((day) => ({ day, ws: dau.find((d) => d.day === day)?.ws ?? 0 }));
  const maxDau = Math.max(1, ...daily.map((d) => d.ws));
  const email = (id: string, kind: string) => <Link className="btn s" href={`/customers/${id}?compose=${kind}#email`}>Email</Link>;

  return (
    <>
      <h1>Growth</h1>
      <Flash msg={msg} />
      <div className="kpis">
        <div className="kpi"><span>Trials close to buying</span><b>{hot.length}</b></div>
        <div className="kpi"><span>Trials slipping</span><b>{risk.length}</b></div>
        <div className="kpi"><span>Ready to upgrade</span><b>{ups.length}</b></div>
        <div className="kpi"><span>Active today · this week</span><b>{seenToday} · {seen7}</b><span>of {live.length} workspaces</span></div>
      </div>

      <section className="card">
        <h2>Trials close to buying</h2>
        <p className="xs mut" style={{ marginTop: 0 }}>They looked at billing, booked meetings or got replies. A short personal note now converts better than any discount.</p>
        {hot.length ? <div className="tw"><table>
          <thead><tr><th>Workspace</th><th className="r">Days left</th><th>Why</th><th>Last seen</th><th /></tr></thead>
          <tbody>{hot.map(({ f, t }) => (
            <tr key={f.id}><td><Link className="b" href={`/customers/${f.id}`}>{f.name}</Link></td><td className="r num">{t.daysLeft}</td><td className="sm">{t.reasons.join(' · ')}</td><td className="sm">{ago(f.lastSeen)}</td><td>{email(f.id, 'convert')}</td></tr>
          ))}</tbody>
        </table></div> : <p className="empty">None right now.</p>}
      </section>

      <section className="card">
        <h2>Trials slipping</h2>
        <p className="xs mut" style={{ marginTop: 0 }}>Stuck before their first email, or gone quiet. Offer to set it up with them.</p>
        {risk.length ? <div className="tw"><table>
          <thead><tr><th>Workspace</th><th className="r">Days left</th><th>What’s wrong</th><th>Last seen</th><th /></tr></thead>
          <tbody>{risk.map(({ f, t }) => (
            <tr key={f.id}><td><Link className="b" href={`/customers/${f.id}`}>{f.name}</Link></td><td className="r num">{t.daysLeft}</td><td className="sm">{t.reasons.join(' · ')}</td><td className="sm">{ago(f.lastSeen)}</td><td>{email(f.id, f.sentTotal ? 'checkin' : 'stuck')}</td></tr>
          ))}</tbody>
        </table></div> : <p className="empty">No trial is stuck.</p>}
      </section>

      <section className="card">
        <h2>Ready to upgrade</h2>
        <p className="xs mut" style={{ marginTop: 0 }}>Paying customers pressing on their plan. They also see an in-app note when they pass 90% of a limit.</p>
        {ups.length ? <div className="tw"><table>
          <thead><tr><th>Workspace</th><th>Now → next</th><th>Why</th><th className="r">MRR</th><th /></tr></thead>
          <tbody>{ups.map(({ f, u }) => (
            <tr key={f.id}><td><Link className="b" href={`/customers/${f.id}`}>{f.name}</Link></td><td className="sm" style={{ whiteSpace: 'nowrap' }}>{PLAN_NAME[f.plan]} → {PLANS[u.to].name}</td><td className="sm">{u.reasons.join(' · ')}</td><td className="r num">{usd(mrrOf({ ...f, billingSubscriptionId: f.paying ? 'x' : null }))}</td><td>{email(f.id, 'upgrade')}</td></tr>
          ))}</tbody>
        </table></div> : <p className="empty">Nobody is near their limits.</p>}
      </section>

      <div className="grid">
        <section className="card">
          <h2>Paying customers to check on</h2>
          {quiet.length ? <table><tbody>{quiet.slice(0, 12).map(({ f, h }) => (
            <tr key={f.id}><td><Link className="b" href={`/customers/${f.id}`}>{f.name}</Link></td><td><span className={`chip ${h.band === 'risk' ? 'bad' : 'warn'}`}>{h.score}</span></td><td className="sm">{h.reasons.slice(0, 2).join(' · ')}</td><td>{email(f.id, 'checkin')}</td></tr>
          ))}</tbody></table> : <p className="empty">Every paying customer looks healthy.</p>}
        </section>
        <section className="card">
          <h2>Usage spikes and drops</h2>
          {changes.length ? <table><tbody>{changes.map(({ f, c }) => (
            <tr key={f.id}><td><Link className="b" href={`/customers/${f.id}`}>{f.name}</Link></td><td><span className={`chip ${c.kind === 'spike' ? 'ok' : 'warn'}`}>{c.kind === 'spike' ? 'Spike' : 'Drop'}</span></td><td className="sm">{c.text}</td></tr>
          ))}</tbody></table> : <p className="empty">Nothing unusual in the last few days.</p>}
        </section>
      </div>

      <div className="grid">
        <section className="card">
          <h2>Looked at billing, last 14 days</h2>
          {billing.length ? <table><tbody>{billing.slice(0, 15).map((f) => (
            <tr key={f.id}><td><Link className="b" href={`/customers/${f.id}`}>{f.name}</Link></td><td className="sm">{f.billingViews14}× · {ago(f.lastBillingView)}</td><td>{f.paying ? <span className="chip ok">{PLAN_NAME[f.plan]}</span> : <span className="chip acc">{PLAN_NAME[f.plan]}, not paying</span>}</td></tr>
          ))}</tbody></table> : <p className="empty">Nobody opened billing.</p>}
        </section>
        <section className="card">
          <h2>How the app is used</h2>
          <div className="row" style={{ alignItems: 'flex-end', gap: 3, height: 64, marginBottom: 4 }} aria-label="Active workspaces per day, last 14 days">
            {daily.map((d) => <div key={d.day} title={`${d.day}: ${d.ws} active`} style={{ flex: 1, height: d.ws ? `${Math.max(6, (d.ws / maxDau) * 100)}%` : 2, background: d.ws ? '#F59E0B' : 'var(--line)', borderRadius: '3px 3px 0 0' }} />)}
          </div>
          <p className="xs mut" style={{ margin: '0 0 10px' }}>Active workspaces per day, last 14 days, peak {maxDau}.</p>
          {pages.length ? <table><thead><tr><th>Page, last 7 days</th><th className="r">Views</th><th className="r">Workspaces</th></tr></thead>
            <tbody>{pages.map((p) => <tr key={p.path}><td className="sm">{p.path}</td><td className="r num">{p.n}</td><td className="r num">{p.ws}</td></tr>)}</tbody></table> : <p className="empty">No page views yet.</p>}
        </section>
      </div>
      <p className="xs mut">Only signed-in users inside the app are counted; you viewing as a user is not. Views are kept 180 days. Average views per active workspace this week: {seen7 ? Math.round(live.reduce((a, f) => a + views7(f), 0) / seen7) : 0}.</p>
    </>
  );
}
