import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { token } from '@frithly/core';
import { googleAuthUrl } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';

/** "Sign in with Google" for the calendar: read meetings, free/busy, and add an event when the user sends an invite. */
export async function GET() {
  await requireWorkspace();
  if (!process.env.GOOGLE_CLIENT_ID) return NextResponse.redirect(new URL('/app/integrations?e=Google+Calendar+isn%E2%80%99t+set+up+on+this+server+yet.', process.env.APP_URL));
  const state = token(16);
  (await cookies()).set('fr_gcal', state, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 600, path: '/' });
  return NextResponse.redirect(googleAuthUrl(state, `${process.env.APP_URL}/api/calendar/google/callback`));
}
