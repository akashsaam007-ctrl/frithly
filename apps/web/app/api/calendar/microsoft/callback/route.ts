import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { encrypt, safeEqual } from '@frithly/core';
import { msCalendarExchange } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';
import { db, eq, workspaces } from '@/lib/db';

const back = (q: string) => NextResponse.redirect(new URL(`/app/integrations?${q}`, process.env.APP_URL));

export async function GET(req: Request) {
  const { ws } = await requireWorkspace();
  const url = new URL(req.url);
  const jar = await cookies();
  const state = jar.get('fr_mscal')?.value ?? '';
  jar.delete('fr_mscal');
  const code = url.searchParams.get('code');
  if (!code || !state || !safeEqual(state, url.searchParams.get('state') ?? '')) return back('e=Microsoft+sign-in+was+cancelled+or+expired.');
  try {
    const m = await msCalendarExchange(code, `${process.env.APP_URL}/api/calendar/microsoft/callback`);
    // Look back a week on the first check, so meetings already on the calendar are found too.
    const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
    await db.update(workspaces).set({ integrations: { ...ws.integrations, microsoft: { enc: encrypt(m.refresh), account: m.account, addedAt: new Date().toISOString(), checkedAt: weekAgo } } }).where(eq(workspaces.id, ws.id));
    return back(`flash=${encodeURIComponent(`Connected to ${m.account}. Meetings with your contacts will show in Calendar.`)}`);
  } catch (e) {
    console.error('outlook calendar sign-in', (e as Error).message);
    return back(`e=${encodeURIComponent('Microsoft didn’t connect. Try again, and accept the calendar permission when asked.')}`);
  }
}
