import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { sendCode, verifyCode } from '@/lib/auth';

/** Plans a visitor can pick on the landing page; anything else is ignored. */
const PLAN_PICKS = ['starter', 'pro', 'scale'];
const planOf = (v: unknown) => (PLAN_PICKS.includes(String(v ?? '')) ? String(v) : '');
/** The buyer typed and the plan picked on the landing page ride along through both sign-in steps. */
const buyerParam = (v: FormDataEntryValue | null, plan?: FormDataEntryValue | null) =>
  `${v ? `&buyer=${encodeURIComponent(String(v).slice(0, 400))}` : ''}${planOf(plan) ? `&plan=${planOf(plan)}` : ''}`;

async function requestCode(fd: FormData) {
  'use server';
  const email = String(fd.get('email') ?? '');
  const b = buyerParam(fd.get('buyer'), fd.get('plan'));
  const r = await sendCode(email);
  if (!r.ok) redirect(`/login?e=${encodeURIComponent(r.error)}&email=${encodeURIComponent(email)}${b}`);
  redirect(`/login?step=code&email=${encodeURIComponent(email)}${b}`);
}

async function checkCode(fd: FormData) {
  'use server';
  const email = String(fd.get('email') ?? '');
  const r = await verifyCode(email, String(fd.get('code') ?? ''));
  if (!r.ok) redirect(`/login?step=code&e=${encodeURIComponent(r.error)}&email=${encodeURIComponent(email)}${buyerParam(fd.get('buyer'), fd.get('plan'))}`);
  // The buyer typed on the landing page pre-fills onboarding (read once there).
  const buyer = String(fd.get('buyer') ?? '').trim().slice(0, 400);
  if (buyer) (await cookies()).set('frithly_buyer', buyer, { maxAge: 86_400, httpOnly: true, sameSite: 'lax', path: '/' });
  // A paid plan picked on the landing page: onboarding ends on Billing with it ready.
  if (planOf(fd.get('plan'))) (await cookies()).set('frithly_plan', planOf(fd.get('plan')), { maxAge: 86_400, httpOnly: true, sameSite: 'lax', path: '/' });
  redirect('/app');
}

export default async function Login({ searchParams }: { searchParams: Promise<{ step?: string; email?: string; e?: string; buyer?: string; plan?: string }> }) {
  const sp = await searchParams;
  const plan = planOf(sp.plan);
  const carry = `${sp.buyer ? `&buyer=${encodeURIComponent(sp.buyer)}` : ''}${plan ? `&plan=${plan}` : ''}`;
  const code = sp.step === 'code';
  const google = !!process.env.GOOGLE_CLIENT_ID;
  return (
    <div className="center">
      <div className="authcard stack">
        <Link href="/" className="brand" style={{ padding: 0 }}><img src="/landing/logo-amber.png" alt="" />Frithly</Link>
        <h1 style={{ fontSize: 24 }}>{code ? 'Check your email' : 'Sign in or start your trial'}</h1>
        <p className="mut">{code ? `We sent a 6-digit code to ${sp.email}. It works for 10 minutes.` : (google ? 'Continue with Google, or get a 6-digit code by email. No password needed.' : 'We’ll email you a 6-digit code. No password needed.')}</p>
        {sp.e && <div className="err">{sp.e}</div>}
        {code ? (
          <form action={checkCode} className="stack">
            <input type="hidden" name="email" value={sp.email ?? ''} />
            {sp.buyer && <input type="hidden" name="buyer" value={sp.buyer} />}
            {plan && <input type="hidden" name="plan" value={plan} />}
            <label>Code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus /></label>
            <button className="btn pri lg">Continue</button>
            <Link className="mut" href={`/login?email=${encodeURIComponent(sp.email ?? '')}${carry}`}>Use a different email or send a new code</Link>
          </form>
        ) : (
          <div className="stack">
            {google && <>
              <a className="btn lg" href={`/api/auth/google/start?x=1${carry}`} style={{ justifyContent: 'center', gap: 10 }}>
                <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.8-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.4 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>
                Continue with Google
              </a>
              <div className="row" style={{ gap: 10, alignItems: 'center' }}><span style={{ flex: 1, height: 1, background: 'var(--line)' }} /><span className="mut" style={{ fontSize: 13 }}>or</span><span style={{ flex: 1, height: 1, background: 'var(--line)' }} /></div>
            </>}
            <form action={requestCode} className="stack">
              {sp.buyer && <input type="hidden" name="buyer" value={sp.buyer} />}
              {plan && <input type="hidden" name="plan" value={plan} />}
              <label>Work email<input name="email" type="email" autoComplete="email" defaultValue={sp.email} required autoFocus={!google} /></label>
              <button className="btn pri lg">Email me a code</button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
