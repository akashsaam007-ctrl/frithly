import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { token } from '@frithly/core';
import { googleLoginUrl } from '@frithly/engine';

/** "Continue with Google" on the sign-in page. Keeps the buyer typed on the landing page. */
export async function GET(req: Request) {
  if (!process.env.GOOGLE_CLIENT_ID) return NextResponse.redirect(new URL('/login?e=Google+sign-in+isn%E2%80%99t+set+up+yet.+Use+your+email+instead.', process.env.APP_URL));
  const state = token(16);
  const q = new URL(req.url).searchParams;
  const buyer = (q.get('buyer') ?? '').trim().slice(0, 400);
  const plan = ['starter', 'pro', 'scale'].includes(q.get('plan') ?? '') ? q.get('plan') : '';
  (await cookies()).set('fr_glogin', JSON.stringify({ state, buyer, plan }), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 600, path: '/' });
  return NextResponse.redirect(googleLoginUrl(state, `${process.env.APP_URL}/api/auth/google/callback`));
}
