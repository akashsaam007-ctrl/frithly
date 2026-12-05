import Link from 'next/link';
import { healthScore } from '@frithly/core';
import { desc, db, workspaceFacts, eq, ilike, inArray, mailboxes, members, monthKey, or, usage, users, workspaces, and } from '@/lib/db';
import { mrrOf, wsIntegrationErrors } from '@/lib/data';
import { PLAN_NAME, ago, day, usd } from '@/lib/fmt';

export default async function Customers({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = ((await searchParams).q ?? '').trim();
  const like = `%${q.replace(/[%_\\]/g, '')}%`;
  // Search: workspace name or website, any member's email, any connected mailbox.
  const ids = q
    ? (await db.selectDistinct({ id: workspaces.id }).from(workspaces)
        .leftJoin(members, eq(members.workspaceId, workspaces.id)).leftJoin(users, eq(users.id, members.userId))
        .leftJoin(mailboxes, eq(mailboxes.workspaceId, workspaces.id))
        .where(or(ilike(workspaces.name, like), ilike(workspaces.website, like), ilike(users.email, like), ilike(mailboxes.email, like))).limit(100)).map((r) => r.id)
    : null;
  const rows = ids && !ids.length ? [] : await db.select({ w: workspaces, owner: users.email, u: usage }).from(workspaces)
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .leftJoin(usage, and(eq(usage.workspaceId, workspaces.id), eq(usage.month, monthKey())))
    .where(ids ? inArray(workspaces.id, ids) : undefined)
    .orderBy(desc(workspaces.createdAt)).limit(100);
  const facts = new Map((await workspaceFacts(db, rows.map((r) => r.w.id))).map((f) => [f.id, f]));

  return (
    <>
      <div className="row wrap"><h1>Customers</h1>
        <form className="row ml" role="search"><input name="q" defaultValue={q} placeholder="Workspace, email, domain or mailbox" style={{ width: 300 }} aria-label="Search customers" /><button className="btn">Search</button></form>
      </div>
      <section className="card">
        {rows.length ? (
          <div className="tw"><table>
            <thead><tr><th>Workspace</th><th>Owner</th><th>Health</th><th>Plan</th><th>Trial / renews</th><th className="r">Companies this month</th><th className="r">MRR</th><th>Signed up</th><th>Flags</th></tr></thead>
            <tbody>{rows.map(({ w, owner, u }) => {
              const errs = wsIntegrationErrors(w);
              return (
                <tr key={w.id}>
                  <td><Link className="b" href={`/customers/${w.id}`}>{w.name}</Link><div className="xs mut">{w.website ?? ''}</div></td>
                  <td className="sm">{owner}</td>
                  <td>{(() => { const f = facts.get(w.id); if (!f) return '—'; const h = healthScore(f); return <span className={`chip ${h.band === 'healthy' ? 'ok' : h.band === 'watch' ? 'warn' : 'bad'}`} title={h.reasons.join(' · ')}>{h.score}</span>; })()}</td>
                  <td>{PLAN_NAME[w.plan]}</td>
                  <td className="sm">{w.plan === 'trial' ? `ends ${day(w.trialEndsAt)}` : w.periodEndsAt ? day(w.periodEndsAt) : '—'}</td>
                  <td className="r num">{u?.opportunities ?? 0}</td>
                  <td className="r num">{mrrOf(w) ? usd(mrrOf(w)) : '—'}</td>
                  <td className="sm">{ago(w.createdAt)}</td>
                  <td className="row wrap g6">
                    {w.suspended && <span className="chip bad">Suspended</span>}
                    {!w.onboardedAt && <span className="chip warn">Setup not finished</span>}
                    {errs.length > 0 && <span className="chip warn">{errs.length} integration error{errs.length > 1 ? 's' : ''}</span>}
                    {Object.keys(w.bonus).length > 0 && <span className="chip acc">Free extras</span>}
                  </td>
                </tr>
              );
            })}</tbody>
          </table></div>
        ) : <p className="empty">{q ? `Nothing matches “${q}”.` : 'No workspaces yet.'}</p>}
      </section>
    </>
  );
}
