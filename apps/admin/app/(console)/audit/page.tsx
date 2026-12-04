import Link from 'next/link';
import { adminAudit, and, db, desc, eq, like, workspaces, type SQL } from '@/lib/db';
import { day } from '@/lib/fmt';

/** Append-only: the database refuses edits and deletes on this table. */
export default async function Audit({ searchParams }: { searchParams: Promise<{ ws?: string; a?: string }> }) {
  const { ws, a } = await searchParams;
  const where: SQL[] = [];
  if (ws && /^[0-9a-f-]{36}$/.test(ws)) where.push(eq(adminAudit.workspaceId, ws));
  if (a) where.push(like(adminAudit.action, `${a.replace(/[%_]/g, '')}%`));
  const rows = await db.select({ l: adminAudit, name: workspaces.name }).from(adminAudit).leftJoin(workspaces, eq(workspaces.id, adminAudit.workspaceId))
    .where(where.length ? and(...where) : undefined).orderBy(desc(adminAudit.at)).limit(300);
  const kinds = ['login', 'impersonate', 'plan', 'trial', 'lookups', 'extras', 'discount', 'workspace', 'mailbox', 'sending', 'domain', 'pool', 'job'];
  return (
    <>
      <div className="row wrap"><h1>Audit log</h1>
        <div className="row wrap g6 ml">{[undefined, ...kinds].map((k) => <Link key={k ?? 'all'} href={k ? `/audit?a=${k}${ws ? `&ws=${ws}` : ''}` : `/audit${ws ? `?ws=${ws}` : ''}`} className={`chip${(a ?? undefined) === k ? ' acc' : ''}`}>{k ?? 'all'}</Link>)}</div>
      </div>
      <section className="card">
        {rows.length ? <div className="tw"><table>
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Workspace</th><th>Target</th><th>Before → after</th><th>IP</th></tr></thead>
          <tbody>{rows.map(({ l, name }) => (
            <tr key={l.id}>
              <td className="sm" style={{ whiteSpace: 'nowrap' }}>{day(l.at)} {l.at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</td>
              <td className="sm">{l.admin}</td><td className="sm b">{l.action}</td>
              <td className="sm">{l.workspaceId ? <Link href={`/customers/${l.workspaceId}`}>{name ?? 'deleted'}</Link> : '—'}</td>
              <td className="xs">{l.target ?? ''}</td>
              <td className="xs mut" style={{ maxWidth: 360, wordBreak: 'break-word' }}>{l.before ? JSON.stringify(l.before) : ''}{l.before && l.after ? ' → ' : ''}{l.after ? JSON.stringify(l.after) : ''}</td>
              <td className="xs mut">{l.ip}</td>
            </tr>
          ))}</tbody>
        </table></div> : <p className="empty">Nothing logged yet.</p>}
      </section>
    </>
  );
}
