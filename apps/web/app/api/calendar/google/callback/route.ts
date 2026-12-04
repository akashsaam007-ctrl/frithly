import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { encrypt, safeEqual } from '@frithly/core';
import { googleExchangeCode } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';
import { db, eq, workspaces } from '@/lib/db';

const back = (q: string) => NextResponse.redirect(new URL(`/app/integrations?${q}`, process.env.APP_URL));

export async function GET(req: Request) {
  const { ws } = await requireWorkspace();
  const url = new URL(req.url);
  const jar = await cookies();
  const state = jar.get('fr_gcal')?.value ?? '';
  jar.delete('fr_gcal');
  const code = url.searchParams.get('code');
  if (!code || !state || !safeEqual(state, url.searchParams.get('state') ?? '')) return back('e=Google+sign-in+was+cancelled+or+expired.');
  try {
    const g = await googleExchangeCode(code, `${process.env.APP_URL}/api/calendar/google/callback`);
    const now = new Date().toISOString();
    // Look back a week on the first check, so meetings already on the calendar are found too.
    const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
    await db.update(workspaces).set({ integrations: { ...ws.integrations, google: { enc: encrypt(g.refresh), account: g.account, addedAt: now, checkedAt: weekAgo, write: g.write } } }).where(eq(workspaces.id, ws.id));
    return back(`flash=${encodeURIComponent(`Connected to ${g.account}. Meetings with your contacts will show in Calendar.`)}`);
  } catch (e) {
    console.error('google calendar sign-in', (e as Error).message);
    return back(`e=${encodeURIComponent('Google didn’t connect. Try again, and allow calendar access when asked.')}`);
  }
}
