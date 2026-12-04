import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { token } from '@frithly/core';
import { msCalendarAuthUrl } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';

/** "Sign in with Microsoft" for the Outlook calendar. */
export async function GET() {
  await requireWorkspace();
  if (!process.env.MS_CLIENT_ID) return NextResponse.redirect(new URL('/app/integrations?e=Outlook+Calendar+isn%E2%80%99t+set+up+on+this+server+yet.', process.env.APP_URL));
  const state = token(16);
  (await cookies()).set('fr_mscal', state, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 600, path: '/' });
  return NextResponse.redirect(msCalendarAuthUrl(state, `${process.env.APP_URL}/api/calendar/microsoft/callback`));
}
