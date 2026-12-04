import Link from 'next/link';
import { db, mailboxes, workspaces, eq, isNotNull } from '@/lib/db';
import { failedJobs, queueStats, wsIntegrationErrors } from '@/lib/data';
import { QUEUE, ago } from '@/lib/fmt';
import { Flash } from '@/components/flash';
import { Confirm } from '@/components/nav';
import { jobAction, resync } from '../../actions';

export default async function Jobs({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const [q, failed, all, mbErr] = await Promise.all([
    queueStats(), failedJobs(),
    db.select().from(workspaces),
    db.select({ m: mailboxes, ws: workspaces.name }).from(mailboxes).innerJoin(workspaces, eq(workspaces.id, mailboxes.workspaceId)).where(isNotNull(mailboxes.lastError)),
  ]);
  const names = [...new Set(q.map((r) => r.name))].sort();
  const n = (name: string, st: string) => q.find((r) => r.name === name && r.state === st)?.n ?? 0;
  const broken = all.map((w) => ({ w, errs: wsIntegrationErrors(w) })).filter((r) => r.errs.length);
  const op = (queue: string, o: string, label: string, id = '', confirm?: string) => (
    <form action={jobAction}><input type="hidden" name="queue" value={queue} /><input type="hidden" name="op" value={o} />{id && <input type="hidden" name="id" value={id} />}
      {confirm ? <Confirm msg={confirm} className="btn s d">{label}</Confirm> : <button className="btn s">{label}</button>}</form>
  );

  return (
    <>
      <h1>Jobs and integrations</h1>
      <Flash msg={msg} />
      <section className="card">
        <h2>Queues</h2>
        {names.length ? <div className="tw"><table>
          <thead><tr><th>Queue</th><th className="r">Waiting</th><th className="r">Running</th><th className="r">Retrying</th><th className="r">Failed</th><th className="r">Done (kept 14 days)</th><th /></tr></thead>
          <tbody>{names.map((name) => (
            <tr key={name}><td>{QUEUE[name] ?? name}<div className="xs mut">{name}</div></td>
              <td className="r num">{n(name, 'created')}</td><td className="r num">{n(name, 'active')}</td><td className="r num">{n(name, 'retry')}</td>
              <td className="r num">{n(name, 'failed') ? <span className="chip bad">{n(name, 'failed')}</span> : 0}</td><td className="r num">{n(name, 'completed')}</td>
              <td>{n(name, 'failed') > 0 && <div className="row g6">{op(name, 'retry-all', 'Retry failed')}{op(name, 'purge', 'Delete failed', '', `Delete every failed ${name} job? They won't run again.`)}</div>}</td></tr>
          ))}</tbody>
        </table></div> : <p className="empty">No queue data in this database. Is the worker running against it?</p>}
      </section>

      <section className="card">
        <h2>Failed jobs</h2>
        {failed.length ? <div className="tw"><table>
          <thead><tr><th>Queue</th><th>Failed</th><th>Error</th><th>Data</th><th /></tr></thead>
          <tbody>{failed.map((j) => (
            <tr key={j.id}><td className="sm">{QUEUE[j.name] ?? j.name}</td><td className="sm" style={{ whiteSpace: 'nowrap' }}>{ago(j.completed_on)}<div className="xs mut">{j.retry_count} retries</div></td>
              <td className="sm" style={{ maxWidth: 380 }}>{j.output?.message ?? '—'}</td><td className="xs mut" style={{ maxWidth: 220, wordBreak: 'break-all' }}>{JSON.stringify(j.data).slice(0, 120)}</td>
              <td><div className="row g6">{op(j.name, 'retry', 'Retry', j.id)}{op(j.name, 'delete', 'Delete', j.id)}</div></td></tr>
          ))}</tbody>
        </table></div> : <p className="empty">No failed jobs.</p>}
      </section>

      <section className="card">
        <h2>Broken integrations</h2>
        <p className="xs mut" style={{ marginTop: 0 }}>Catch these before customers notice: an expired token fails the same way every sync until they reconnect.</p>
        {broken.length || mbErr.length ? <div className="tw"><table>
          <thead><tr><th>Workspace</th><th>What</th><th>Error</th><th /></tr></thead>
          <tbody>
            {broken.map(({ w, errs }) => errs.map((e, i) => (
              <tr key={w.id + e.name}><td className="sm"><Link className="b" href={`/customers/${w.id}`}>{w.name}</Link></td><td className="sm">{e.name}</td><td className="sm" style={{ maxWidth: 420 }}>{e.error}</td>
                <td>{i === 0 && <form action={resync}><input type="hidden" name="ws" value={w.id} /><button className="btn s">Clear + sync</button></form>}</td></tr>
            )))}
            {mbErr.map(({ m, ws }) => (
              <tr key={m.id}><td className="sm"><Link className="b" href={`/customers/${m.workspaceId}`}>{ws}</Link></td><td className="sm">Mailbox {m.email}</td><td className="sm" style={{ maxWidth: 420 }}>{m.lastError}</td><td /></tr>
            ))}
          </tbody>
        </table></div> : <p className="empty">Everything connected is working.</p>}
      </section>
    </>
  );
}
