import { loginAction } from '../actions';

export const dynamic = 'force-dynamic';

export default async function Login({ searchParams }: { searchParams: Promise<{ e?: string }> }) {
  const { e } = await searchParams;
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20, background: 'var(--side)' }}>
      <form action={loginAction} className="card col" style={{ gap: 12, width: 340 }}>
        <h1>Frithly admin</h1>
        <p className="mut sm" style={{ margin: 0 }}>Password and the 6-digit code from your authenticator app.</p>
        {e && <div className="chip bad" style={{ whiteSpace: 'normal', borderRadius: 8, padding: '6px 10px' }} role="alert">{e}</div>}
        <label className="f">Email<input name="email" type="email" autoComplete="username" required /></label>
        <label className="f">Password<input name="password" type="password" autoComplete="current-password" required /></label>
        <label className="f">Authenticator code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required /></label>
        <button className="btn p">Sign in</button>
      </form>
    </main>
  );
}
