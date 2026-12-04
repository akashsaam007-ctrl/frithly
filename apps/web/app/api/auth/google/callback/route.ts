import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { safeEqual } from '@frithly/core';
import { googleLoginEmail } from '@frithly/engine';
import { startSession } from '@/lib/auth';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const to = (p: string) => NextResponse.redirect(new URL(p, process.env.APP_URL));
  const jar = await cookies();
  let saved: { state?: string; buyer?: string; plan?: string } = {};
  try { saved = JSON.parse(jar.get('fr_glogin')?.value ?? '{}'); } catch { /* treated as expired below */ }
  jar.delete('fr_glogin');
  const code = url.searchParams.get('code');
  if (!code || !saved.state || !safeEqual(saved.state, url.searchParams.get('state') ?? '')) return to('/login?e=Google+sign-in+was+cancelled+or+expired.+Try+again.');
  try {
    const g = await googleLoginEmail(code, `${process.env.APP_URL}/api/auth/google/callback`);
    await startSession(g.email, g.name);
  } catch (e) {
    console.error('google login', (e as Error).message);
    return to(`/login?e=${encodeURIComponent('Google sign-in didn’t work. Try again, or use your email instead.')}`);
  }
  // The buyer typed on the landing page pre-fills onboarding (read once there).
  if (saved.buyer) jar.set('frithly_buyer', saved.buyer, { maxAge: 86_400, httpOnly: true, sameSite: 'lax', path: '/' });
  if (saved.plan && ['starter', 'pro', 'scale'].includes(saved.plan)) jar.set('frithly_plan', saved.plan, { maxAge: 86_400, httpOnly: true, sameSite: 'lax', path: '/' });
  return to('/app');
}
