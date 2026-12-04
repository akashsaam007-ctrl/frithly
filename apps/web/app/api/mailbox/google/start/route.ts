import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { token } from '@frithly/core';
import { googleMailAuthUrl } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';

/** "Continue with Google" for a Gmail / Google Workspace sending mailbox. ?existing=1: the inbox they already send from (no warm-up). */
export async function GET(req: Request) {
  await requireWorkspace();
  if (!process.env.GOOGLE_CLIENT_ID) return NextResponse.redirect(new URL('/app/outreach?e=Google+sign-in+isn%E2%80%99t+set+up+on+this+server+yet.', process.env.APP_URL));
  const state = token(16);
  const existing = new URL(req.url).searchParams.get('existing') === '1';
  (await cookies()).set('fr_gmail', JSON.stringify({ state, existing }), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 600, path: '/' });
  return NextResponse.redirect(googleMailAuthUrl(state, `${process.env.APP_URL}/api/mailbox/google/callback`));
}
