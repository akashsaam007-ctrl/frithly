import Link from 'next/link';
import { checkEmail } from '@frithly/core';
import { and, companies, contacts, count, credits, db, desc, domainMail, drafts, eq, finderStats, gte, like, mailboxes, messages, opportunities, signals, sql, workspaces } from '@/lib/db';
import { monthStart } from '@/lib/data';
import { ago, pct } from '@/lib/fmt';
import { getSetting, type Sending } from '@/lib/settings';
import { Flash } from '@/components/flash';
import { Confirm } from '@/components/nav';
import { pauseMailbox, setSending, unpauseMailbox } from '../../actions';

export default async function SendingPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const d14 = new Date(Date.now() - 14 * 86_400_000), d7 = new Date(Date.now() - 7 * 86_400_000);
  const [sw, mstats, mbs, recent, finders, [refunds], [catchAll]] = await Promise.all([
    getSetting<Sending>('sending', {}),
    db.select({
      mb: messages.mailboxId,
      sent: sql<number>`count(*) filter (where ${messages.direction} = 'out')::int`,
      bounced: sql<number>`count(*) filter (where ${messages.classification} = 'bounce')::int`,
      optout: sql<number>`count(*) filter (where ${messages.classification} = 'optout')::int`,
    }).from(messages).where(gte(messages.at, d14)).groupBy(messages.mailboxId),
    db.select({ m: mailboxes, ws: workspaces.name }).from(mailboxes).innerJoin(workspaces, eq(workspaces.id, mailboxes.workspaceId)),
    // First emails written in the last week, checked again with today's rules.
    db.select({ d: drafts, c: companies, ct: contacts, s: signals.label, w: workspaces }).from(drafts)
      .innerJoin(opportunities, eq(opportunities.id, drafts.opportunityId)).innerJoin(companies, eq(companies.id, opportunities.companyId))
      .innerJoin(workspaces, eq(workspaces.id, opportunities.workspaceId)).leftJoin(contacts, eq(contacts.id, opportunities.contactId))
      .leftJoin(signals, eq(signals.id, opportunities.signalId))
      .where(and(eq(drafts.stepIndex, 0), gte(drafts.createdAt, d7))).orderBy(desc(drafts.createdAt)).limit(400),
    db.select().from(finderStats).orderBy(desc(finderStats.sent)),
    db.select({ n: count() }).from(credits).where(and(like(credits.reason, 'Email bounced%'), gte(credits.at, monthStart()))),
    db.select({ n: count(), ca: sql<number>`count(*) filter (where ${domainMail.catchAll})::int` }).from(domainMail),
  ]);

  const board = mbs.map(({ m, ws }) => ({ m, ws, ...(mstats.find((s) => s.mb === m.id) ?? { sent: 0, bounced: 0, optout: 0 }) }))
    .filter((r) => r.sent || r.m.status !== 'active')
    .sort((a, b) => Number(b.m.status !== 'active') - Number(a.m.status !== 'active') || b.bounced / (b.sent || 1) - a.bounced / (a.sent || 1));

  const checked = recent.map((r) => {
    const s = r.w.sending;
    const fails = checkEmail({ companyName: r.c.name, domain: r.c.domain, contactRole: r.ct?.role ?? null, signalLabel: r.s ?? undefined, emailStatus: r.ct?.emailStatus ?? 'none', emailConfidence: r.ct?.emailConfidence ?? null, signature: s?.signature ?? '', postalAddress: s?.postalAddress ?? '', optOutLine: s?.optOutLine ?? '', subject: r.d.subject, body: r.d.body }).filter((x) => !x.pass);
    return { ...r, fails };
  });
  const flagged = checked.filter((r) => r.fails.length);
  const byRule = new Map<string, number>();
  for (const r of flagged) for (const f of r.fails) byRule.set(f.label.replace(/\s*\(.*\)$/, ''), (byRule.get(f.label.replace(/\s*\(.*\)$/, '')) ?? 0) + 1);

  return (
    <>
      <h1>Sending and QA</h1>
      <Flash msg={msg} />
      <section className="card">
        <h2>Circuit breaker</h2>
        <form action={setSending} className="col" style={{ gap: 10 }}>
          <div className="row wrap" style={{ gap: 18 }}>
            <label className="row sm b"><input type="checkbox" name="all" defaultChecked={!!sw.all} /> Stop all sending, every workspace</label>
            <span className="mut sm">or pause one provider:</span>
            {(['google', 'microsoft', 'smtp'] as const).map((p) => <label key={p} className="row sm"><input type="checkbox" name={p} defaultChecked={sw.providers?.includes(p)} /> {p === 'google' ? 'Gmail' : p === 'microsoft' ? 'Outlook' : 'SMTP'}</label>)}
          </div>
          <div className="row wrap"><input name="reason" defaultValue={sw.reason ?? ''} placeholder="Why (shown on the admin banner)" className="f1" aria-label="Reason" />
            <Confirm msg="Change sending for every customer?" className="btn p">Save</Confirm></div>
          <p className="xs mut" style={{ margin: 0 }}>Takes effect on the worker’s next minute. Emails wait in place and go out after you switch back on; nothing is lost.</p>
        </form>
      </section>

      <section className="card">
        <h2>Mailboxes by bounce rate, last 14 days</h2>
        {board.length ? <div className="tw"><table>
          <thead><tr><th>Mailbox</th><th>Workspace</th><th className="r">Sent</th><th className="r">Bounced</th><th className="r">Opt-outs</th><th>Status</th><th /></tr></thead>
          <tbody>{board.slice(0, 40).map((r) => {
            const rate = r.sent ? r.bounced / r.sent : 0;
            return (
              <tr key={r.m.id}>
                <td>{r.m.email}<div className="xs mut">{r.m.provider}</div></td>
                <td className="sm"><Link href={`/customers/${r.m.workspaceId}`}>{r.ws}</Link></td>
                <td className="r num">{r.sent}</td>
                <td className="r num"><span className={rate > 0.05 ? 'chip bad' : rate > 0.02 ? 'chip warn' : ''}>{r.bounced} · {pct(rate)}</span></td>
                <td className="r num">{r.optout}{r.sent ? ` · ${pct(r.optout / r.sent)}` : ''}</td>
                <td>{r.m.status === 'active' ? <span className="chip ok">Sending</span> : <span className="chip bad">Paused</span>}{r.m.lastError && <div className="xs mut" style={{ maxWidth: 300 }}>{r.m.lastError}</div>}</td>
                <td>{r.m.status === 'active'
                  ? <form action={pauseMailbox}><input type="hidden" name="id" value={r.m.id} /><Confirm msg={`Pause ${r.m.email}?`} className="btn s d">Pause</Confirm></form>
                  : <form action={unpauseMailbox}><input type="hidden" name="id" value={r.m.id} /><button className="btn s" title="After fixing DNS or warm-up">Unpause</button></form>}</td>
              </tr>
            );
          })}</tbody>
        </table></div> : <p className="empty">No email sent in the last 14 days.</p>}
      </section>

      <div className="grid">
        <section className="card">
          <h2>Email QA, first emails this week</h2>
          <p className="sm" style={{ marginTop: 0 }}><b className="num">{flagged.length}</b> of {checked.length} fail at least one check (they can’t be sent until fixed).</p>
          {byRule.size ? <table><thead><tr><th>Check that failed</th><th className="r">Emails</th></tr></thead>
            <tbody>{[...byRule].sort((a, b) => b[1] - a[1]).map(([k, n]) => <tr key={k}><td>{k}</td><td className="r num">{n}</td></tr>)}</tbody></table> : <p className="empty">Every draft passes.</p>}
          <p className="xs mut" style={{ marginBottom: 0 }}>The checks (word limits, one question, banned words, footer) live in <code>packages/core/src/checks.ts</code>; the country block in <code>compliance.ts</code>.</p>
        </section>
        <section className="card">
          <h2>Email finding and verification</h2>
          {finders.length ? <table>
            <thead><tr><th>Source</th><th className="r">Found</th><th className="r">Sent</th><th className="r">Bounced</th></tr></thead>
            <tbody>{finders.map((f) => <tr key={f.source}><td>{f.source}</td><td className="r num">{f.found}</td><td className="r num">{f.sent}</td><td className="r num"><span className={f.sent && f.bounced / f.sent > 0.05 ? 'chip bad' : ''}>{f.bounced}{f.sent ? ` · ${pct(f.bounced / f.sent)}` : ''}</span></td></tr>)}</tbody>
          </table> : <p className="empty">No finder data yet.</p>}
          <p className="sm" style={{ marginBottom: 0 }}>{refunds?.n ?? 0} lookups refunded for bounces this month · {catchAll?.ca ?? 0} of {catchAll?.n ?? 0} checked domains accept any address (catch-all).</p>
        </section>
      </div>

      {flagged.length > 0 && (
        <section className="card">
          <h2>Flagged drafts</h2>
          <div className="col" style={{ gap: 8 }}>{flagged.slice(0, 20).map((r) => (
            <details key={r.d.id}>
              <summary className="sm"><b>{r.c.name}</b> · <Link href={`/customers/${r.w.id}`}>{r.w.name}</Link> · {ago(r.d.createdAt)} · {r.fails.map((f) => <span key={f.id} className="chip warn" style={{ marginLeft: 4 }}>{f.label}</span>)}</summary>
              <pre>{r.d.subject}{'\n\n'}{r.d.body}</pre>
            </details>
          ))}</div>
        </section>
      )}
    </>
  );
}
