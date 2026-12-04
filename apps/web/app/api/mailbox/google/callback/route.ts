import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { and, count, db, eq, mailboxes } from '@/lib/db';
import { encrypt, planLimits, safeEqual, type PlanKey } from '@frithly/core';
import { googleMailExchange } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';

const DAY = 86_400_000;

export async function GET(req: Request) {
  const { ws } = await requireWorkspace();
  const url = new URL(req.url);
  const back = (q: string) => NextResponse.redirect(new URL(`/app/outreach?${q}`, process.env.APP_URL));
  const jar = await cookies();
  let saved: { state?: string; existing?: boolean } = {};
  try { saved = JSON.parse(jar.get('fr_gmail')?.value ?? '{}'); } catch { /* treated as expired below */ }
  jar.delete('fr_gmail');
  const code = url.searchParams.get('code');
  if (!code || !saved.state || !safeEqual(saved.state, url.searchParams.get('state') ?? '')) return back('e=Google+sign-in+was+cancelled+or+expired');
  const lim = planLimits((ws.plan === 'expired' ? 'trial' : ws.plan) as PlanKey, ws.addons);
  const [{ n }] = await db.select({ n: count() }).from(mailboxes).where(eq(mailboxes.workspaceId, ws.id));
  try {
    const g = await googleMailExchange(code, `${process.env.APP_URL}/api/mailbox/google/callback`);
    const [have] = await db.select({ id: mailboxes.id }).from(mailboxes).where(and(eq(mailboxes.workspaceId, ws.id), eq(mailboxes.email, g.email))).limit(1);
    if (!have && n >= lim.mailboxes) return back('e=Mailbox+limit+reached+for+your+plan');
    // An inbox you already send from is warm: full volume today. A new domain ramps up over 3 weeks.
    const warm = saved.existing ? new Date(Date.now() - 21 * DAY) : new Date();
    await db.insert(mailboxes).values({ workspaceId: ws.id, email: g.email, fromName: null, provider: 'google', config: {}, secretEnc: encrypt(g.refresh), warmupStartedAt: warm })
      .onConflictDoUpdate({ target: [mailboxes.workspaceId, mailboxes.email], set: { provider: 'google', secretEnc: encrypt(g.refresh), status: 'active', lastError: null } });
  } catch (e) {
    console.error('gmail sign-in', (e as Error).message);
    return back(`e=${encodeURIComponent('Google didn’t connect the mailbox. Try again and allow Frithly to send and read email when asked.')}`);
  }
  return back('saved=mailbox');
}
