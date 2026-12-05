import Link from 'next/link';
import { PLANS, type PlanKey } from '@frithly/core';
import { and, count, credits, db, eq, gte, mailboxes, monthKey, billingEvents, sum, workspaces } from '@/lib/db';
import { PAID, costsThisMonth, monthStart, mrrOf, queueStats, wsIntegrationErrors } from '@/lib/data';
import { pct, usd, usd2 } from '@/lib/fmt';
import { Flash } from '@/components/flash';

export default async function Overview({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const now = Date.now(), d30 = new Date(now - 30 * 86_400_000);
  // shortcut: loads every workspace into memory; move these sums into SQL past a few thousand workspaces.
  const [all, ev, [packs], [paused], queues, cost] = await Promise.all([
    db.select().from(workspaces),
    db.select({ type: billingEvents.type, n: count() }).from(billingEvents).where(gte(billingEvents.createdAt, d30)).groupBy(billingEvents.type),
    db.select({ n: sum(credits.delta) }).from(credits).where(and(eq(credits.reason, 'pack'), gte(credits.at, monthStart()))),
    db.select({ n: count() }).from(mailboxes).where(eq(mailboxes.status, 'paused')),
    queueStats(),
    costsThisMonth(),
  ]);
  const evn = (t: string) => ev.find((e) => e.type === t)?.n ?? 0;
  const paying = all.filter((w) => mrrOf(w) > 0);
  const comped = all.filter((w) => PAID.includes(w.plan) && !w.billingSubscriptionId);
  const trials = all.filter((w) => w.plan === 'trial' && (!w.trialEndsAt || w.trialEndsAt.getTime() > now));
  const mrr = paying.reduce((a, w) => a + mrrOf(w), 0);
  const packUsd = (Number(packs?.n ?? 0) / 1000) * 49;
  // Trials that ended in the last 90 days, and how many of them pay now.
  const ended = all.filter((w) => w.trialEndsAt && w.trialEndsAt.getTime() < now && w.trialEndsAt.getTime() > now - 90 * 86_400_000);
  const converted = ended.filter((w) => !!w.billingSubscriptionId).length;
  const failed24 = queues.reduce((a, q) => a + q.failed_24h, 0);
  const intErr = all.filter((w) => wsIntegrationErrors(w).length).length;
  const suspended = all.filter((w) => w.suspended).length;
  const signups7 = all.filter((w) => w.createdAt.getTime() > now - 7 * 86_400_000).length;

  const byPlan = (['starter', 'pro', 'agency'] as PlanKey[]).map((p) => {
    const ws = paying.filter((w) => w.plan === p);
    return { p, n: ws.length, mrr: ws.reduce((a, w) => a + mrrOf(w), 0), addons: ws.reduce((a, w) => a + mrrOf(w) - (PLANS[p].usd ?? 0), 0) };
  });
  const margins = all.map((w) => ({ w, rev: mrrOf(w), ...(cost.rows.get(w.id) ?? { cost: 0, ai: 0, email: 0, phone: 0, fit: 0, credits: 0, real: false }) }))
    .filter((r) => r.cost > 0).sort((a, b) => b.cost - a.cost).slice(0, 15);
  const alerts = [
    failed24 && { t: `${failed24} jobs failed in the last 24 hours`, href: '/jobs' },
    paused.n && { t: `${paused.n} mailboxes are paused (bounces or by hand)`, href: '/sending' },
    intErr && { t: `${intErr} workspaces have a broken integration`, href: '/jobs' },
    evn('transaction.payment_failed') && { t: `${evn('transaction.payment_failed')} failed payments in 30 days`, href: '/customers' },
  ].filter(Boolean) as { t: string; href: string }[];

  return (
    <>
      <div className="row"><h1>Overview</h1><span className="mut sm ml">{all.length} workspaces · {signups7} new this week</span></div>
      <Flash msg={msg} />
      {alerts.length > 0 && <div className="card col" style={{ gap: 6 }}>{alerts.map((a) => <Link key={a.t} href={a.href} className="row sm"><span className="chip warn">Check</span>{a.t}</Link>)}</div>}

      <div className="kpis">
        <div className="kpi"><span>MRR (list price)</span><b>{usd(mrr)}</b></div>
        <div className="kpi"><span>ARR</span><b>{usd(mrr * 12)}</b></div>
        <div className="kpi"><span>Paying workspaces</span><b>{paying.length}</b></div>
        <div className="kpi"><span>Active trials</span><b>{trials.length}</b></div>
        <div className="kpi"><span>Trial → paid (90 days)</span><b>{ended.length ? pct(converted / ended.length) : '—'}</b><span>{converted} of {ended.length}</span></div>
        <div className="kpi"><span>Top-ups this month</span><b>{usd(packUsd)}</b></div>
        <div className="kpi"><span>Cancelled (30 days)</span><b>{evn('subscription.canceled')}</b></div>
        <div className="kpi"><span>Failed payments (30 days)</span><b>{evn('transaction.payment_failed')}</b></div>
      </div>

      <div className="grid">
        <section className="card">
          <h2>Revenue by plan</h2>
          <table><thead><tr><th>Plan</th><th className="r">Workspaces</th><th className="r">Add-ons</th><th className="r">MRR</th></tr></thead>
            <tbody>{byPlan.map((r) => <tr key={r.p}><td>{PLANS[r.p].name} · {usd(PLANS[r.p].usd ?? 0)}</td><td className="r num">{r.n}</td><td className="r num">{usd(r.addons)}</td><td className="r num b">{usd(r.mrr)}</td></tr>)}</tbody>
          </table>
          <p className="xs mut" style={{ marginBottom: 0 }}>List prices; first-month offers and coupons are not taken off. {comped.length ? `${comped.length} on a paid plan without a subscription (set by hand), not counted. ` : ''}{suspended ? `${suspended} suspended.` : ''}</p>
        </section>

        <section className="card">
          <h2>Costs this month</h2>
          <dl className="kv">
            <dt>Anthropic (AI)</dt><dd className="num">{cost.real?.month === monthKey() && cost.real.anthropicUsd !== undefined ? `${usd2(cost.real.anthropicUsd)} real` : 'not connected'}</dd>
            <dt>LeadMagic credits used</dt><dd className="num">{cost.real?.month === monthKey() && cost.real.lmUsed !== undefined ? `${Math.round(cost.real.lmUsed).toLocaleString()} credits · ${usd2(cost.real.lmUsed * (cost.unit.leadmagicCredit ?? 0))}` : 'not connected'}{cost.real?.lmBalance !== undefined ? ` · ${Math.round(cost.real.lmBalance).toLocaleString()} left` : ''}</dd>
            <dt>Margins below use</dt><dd>{cost.isReal ? <span className="chip ok">real costs, shared by usage</span> : <span className="chip warn">your estimates</span>}</dd>
          </dl>
          {cost.real?.error && <p className="xs" style={{ color: 'var(--bad)', marginBottom: 0 }}>Last check failed: {cost.real.error}</p>}
          <p className="xs mut" style={{ marginBottom: 0 }}><Link href="/settings">Settings</Link> has unit costs and how to connect real ones.</p>
        </section>
      </div>

      <section className="card">
        <h2>Margin watch: highest cost this month {cost.isReal ? <span className="chip ok">real</span> : <span className="chip warn">estimated</span>}</h2>
        {margins.length ? (
          <div className="tw"><table>
            <thead><tr><th>Workspace</th><th>Plan</th><th className="r">AI drafts</th><th className="r">Paid lookups</th><th className="r">Phones</th><th className="r">Fit checks</th><th className="r">Est. cost</th><th className="r">Revenue</th><th className="r">Margin</th></tr></thead>
            <tbody>{margins.map((r) => {
              const m = r.rev ? (r.rev - r.cost) / r.rev : null;
              return (
                <tr key={r.w.id}>
                  <td><Link href={`/customers/${r.w.id}`} className="b">{r.w.name}</Link></td><td>{PLANS[r.w.plan as PlanKey]?.name ?? 'Expired'}</td>
                  <td className="r num">{r.ai}</td><td className="r num">{r.email}</td><td className="r num">{r.phone}</td><td className="r num">{r.fit}</td>
                  <td className="r num">{usd2(r.cost)}</td><td className="r num">{usd(r.rev)}</td>
                  <td className="r">{m === null ? <span className="chip warn">No revenue</span> : <span className={`chip ${m < 0.7 ? 'bad' : 'ok'}`}>{pct(m)}</span>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        ) : <p className="empty">No paid usage recorded this month yet.</p>}
      </section>
    </>
  );
}
