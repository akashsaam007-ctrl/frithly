import Link from 'next/link';
import { and, asc, companies, count, db, desc, eq, gte, inArray, like, orgs, signals, sql, workspaces } from '@/lib/db';
import { queueStats } from '@/lib/data';
import { QUEUE, ago, day } from '@/lib/fmt';
import { Flash } from '@/components/flash';
import { Confirm } from '@/components/nav';
import { addToPool, blockDomain, unblockDomain } from '../../actions';

/** How often each scheduled job should finish; 3 missed runs = stale. */
const EVERY_MIN: Record<string, number> = { 'send-tick': 1, 'poll-tick': 5, 'crm-tick': 5, 'integrations-tick': 5, 'scan-tick': 20, 'release-tick': 60, 'learn-tick': 1440, 'pool-tick': 1440, 'discover-tick': 1440 };

export default async function Engine({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const d7 = new Date(Date.now() - 7 * 86_400_000);
  const [q, pool, fresh, sig, [hot], overdue, blocked, [formd]] = await Promise.all([
    queueStats(),
    db.select({ source: orgs.source, status: orgs.status, n: count() }).from(orgs).groupBy(orgs.source, orgs.status),
    db.select({ source: orgs.source, n: count() }).from(orgs).where(and(gte(orgs.lastSeen, d7), eq(orgs.status, 'active'))).groupBy(orgs.source),
    db.select({
      subtype: signals.subtype, n: count(),
      ok: sql<number>`count(*) filter (where ${signals.verified})::int`,
      rejected: sql<number>`count(*) filter (where ${signals.verified} = false)::int`,
    }).from(signals).where(gte(signals.seenAt, d7)).groupBy(signals.subtype).orderBy(desc(count())),
    db.select({ n: count(), late: sql<number>`count(*) filter (where ${companies.lastScannedAt} < now() - interval '12 hours' or ${companies.lastScannedAt} is null)::int` })
      .from(companies).innerJoin(workspaces, eq(workspaces.id, companies.workspaceId)).where(and(eq(companies.tier, 'hot'), inArray(workspaces.plan, ['pro', 'agency']))),
    db.select({ c: companies, ws: workspaces.name, wsId: workspaces.id }).from(companies).innerJoin(workspaces, eq(workspaces.id, companies.workspaceId))
      .where(and(eq(companies.tier, 'hot'), inArray(workspaces.plan, ['pro', 'agency']), sql`(${companies.lastScannedAt} < now() - interval '12 hours' or ${companies.lastScannedAt} is null)`))
      .orderBy(asc(companies.lastScannedAt)).limit(12),
    db.select().from(orgs).where(like(orgs.retiredReason, 'Blocked by Frithly%')).orderBy(asc(orgs.domain)).limit(200),
    db.select({ at: sql<string | null>`max(${orgs.lastSeen})`, funded: sql<string | null>`max(${orgs.fundedAt})` }).from(orgs).where(eq(orgs.source, 'sec_form_d')),
  ]);

  const names = [...new Set([...Object.keys(EVERY_MIN), ...q.map((r) => r.name)])];
  const jobs = names.map((n) => {
    const rs = q.filter((r) => r.name === n);
    const last = rs.map((r) => r.last_done).filter(Boolean).sort().pop() ?? null;
    const every = EVERY_MIN[n];
    const stale = every ? !last || Date.now() - new Date(last).getTime() > every * 3 * 60_000 : false;
    return { n, last, stale, every, done: rs.reduce((a, r) => a + r.done_24h, 0), failed: rs.reduce((a, r) => a + r.failed_24h, 0), waiting: rs.filter((r) => ['created', 'retry'].includes(r.state)).reduce((a, r) => a + r.n, 0) };
  });
  const sources = [...new Set(pool.map((p) => p.source ?? 'unknown'))];

  return (
    <>
      <h1>Signal engine</h1>
      <Flash msg={msg} />
      <section className="card">
        <h2>Jobs and feeds</h2>
        <div className="tw"><table>
          <thead><tr><th>Job</th><th>Last finished</th><th className="r">Done 24h</th><th className="r">Failed 24h</th><th className="r">Waiting</th><th>Health</th></tr></thead>
          <tbody>{jobs.map((j) => (
            <tr key={j.n}><td>{QUEUE[j.n] ?? j.n}</td><td className="sm">{ago(j.last)}</td><td className="r num">{j.done}</td><td className="r num">{j.failed}</td><td className="r num">{j.waiting}</td>
              <td>{j.stale ? <span className="chip bad">Not running</span> : j.failed ? <span className="chip warn">Some failures</span> : <span className="chip ok">OK</span>}</td></tr>
          ))}</tbody>
        </table></div>
        {!q.length && <p className="empty">No job history in this database. Is the worker running against it?</p>}
      </section>

      <div className="grid">
        <section className="card">
          <h2>Shared company pool</h2>
          <table>
            <thead><tr><th>Source</th><th className="r">Active</th><th className="r">Retired</th><th className="r">Seen 7d</th></tr></thead>
            <tbody>{sources.map((s) => (
              <tr key={s}><td>{s === 'sec_form_d' ? 'SEC Form D' : s === 'unknown' ? 'Scans (before sources were kept)' : s}</td>
                <td className="r num">{pool.find((p) => (p.source ?? 'unknown') === s && p.status === 'active')?.n ?? 0}</td>
                <td className="r num">{pool.find((p) => (p.source ?? 'unknown') === s && p.status === 'retired')?.n ?? 0}</td>
                <td className="r num">{fresh.find((p) => (p.source ?? 'unknown') === s)?.n ?? 0}</td></tr>
            ))}</tbody>
          </table>
          <p className="xs mut" style={{ marginBottom: 0 }}>Form D feed last ran {ago(formd?.at)}; newest raise filed {day(formd?.funded)}.</p>
        </section>

        <section className="card">
          <h2>Signals found, last 7 days</h2>
          {sig.length ? <table>
            <thead><tr><th>Type</th><th className="r">Found</th><th className="r">Confirmed</th><th className="r">Rejected</th></tr></thead>
            <tbody>{sig.slice(0, 14).map((s) => <tr key={s.subtype ?? 'x'}><td>{s.subtype ?? 'other'}</td><td className="r num">{s.n}</td><td className="r num">{s.ok}</td><td className="r num">{s.rejected}</td></tr>)}</tbody>
          </table> : <p className="empty">None this week.</p>}
        </section>

        <section className="card">
          <h2>Hot companies (Pro and Scale, checked twice a day)</h2>
          <p className="sm" style={{ marginTop: 0 }}><b className="num">{hot?.n ?? 0}</b> hot · <span className={hot?.late ? 'b' : ''}>{hot?.late ?? 0} not checked in 12+ hours</span></p>
          {overdue.length ? <table><tbody>{overdue.map((o) => <tr key={o.c.id}><td>{o.c.name}<div className="xs mut">{o.c.domain}</div></td><td className="sm"><Link href={`/customers/${o.wsId}`}>{o.ws}</Link></td><td className="sm">{ago(o.c.lastScannedAt)}</td></tr>)}</tbody></table> : <p className="empty">All on time.</p>}
        </section>
      </div>

      <div className="grid">
        <section className="card">
          <h2>Add a company to the pool</h2>
          <form action={addToPool} className="col" style={{ gap: 10 }}>
            <div className="row wrap" style={{ gap: 12 }}>
              <label className="f">Domain<input name="domain" placeholder="acme.com" required /></label>
              <label className="f">Name<input name="name" placeholder="Acme" /></label>
            </div>
            <div className="row wrap" style={{ gap: 12 }}>
              <label className="f">Raised on (optional)<input name="fundedAt" type="date" /></label>
              <label className="f">Amount, USD<input name="amount" type="number" min="0" placeholder="5000000" /></label>
              <label className="f f1">Source link<input name="url" type="url" placeholder="https://…" /></label>
            </div>
            <div className="row"><span className="xs mut f1">With a raise, workspaces that fit draw it as a funding signal, like a Form D filing.</span><button className="btn">Add to pool</button></div>
          </form>
        </section>

        <section className="card">
          <h2>Block a domain for everyone</h2>
          <form action={blockDomain} className="row wrap">
            <input name="domain" placeholder="spammy-site.com" required aria-label="Domain" />
            <input name="reason" placeholder="Why (noisy, dead, parked…)" className="f1" aria-label="Reason" />
            <Confirm msg="Block this domain for every workspace? Companies a customer imported themselves are left alone." className="btn d">Block</Confirm>
          </form>
          {blocked.length ? <table style={{ marginTop: 10 }}><tbody>{blocked.map((b) => (
            <tr key={b.domain}><td className="b">{b.domain}</td><td className="xs mut">{b.retiredReason?.replace('Blocked by Frithly: ', '')}</td><td><form action={unblockDomain}><input type="hidden" name="domain" value={b.domain} /><button className="btn s">Unblock</button></form></td></tr>
          ))}</tbody></table> : <p className="empty">Nothing blocked.</p>}
        </section>
      </div>
      <p className="xs mut">Scoring weights and penalties (layoffs, for example) live in code, in <code>packages/core/src/scoring.ts</code>. Per-workspace learned weights are on each customer’s page.</p>
    </>
  );
}
