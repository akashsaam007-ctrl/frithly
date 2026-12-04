import { requireAdmin } from '@/lib/auth';
import { getSetting, type Sending } from '@/lib/settings';
import { Nav } from '@/components/nav';
import { logoutAction } from '../actions';

export const dynamic = 'force-dynamic';

export default async function Console({ children }: { children: React.ReactNode }) {
  const a = await requireAdmin();
  const s = await getSetting<Sending>('sending', {});
  return (
    <div className="app">
      <aside className="side">
        <div className="brand">Frithly <i>ADMIN</i></div>
        <Nav />
        <div className="who" style={{ marginTop: 'auto' }}>{a.email}</div>
        <form action={logoutAction} style={{ margin: 0 }}><button className="btn s">Sign out</button></form>
      </aside>
      <main className="main">
        {(s.all || !!s.providers?.length) && (
          <a href="/sending" className="halt" style={{ textDecoration: 'none' }}>
            {s.all ? 'All sending is stopped' : `Sending paused for ${s.providers!.join(', ')}`}{s.reason ? `: ${s.reason}` : ''}. Open Sending & QA to turn it back on.
          </a>
        )}
        {children}
      </main>
    </div>
  );
}
