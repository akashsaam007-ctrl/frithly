import { NextResponse } from 'next/server';
import { currentSession, signOutEverywhere } from '@/lib/auth';

/** Ends every session of this user, on every device. */
export async function POST(req: Request) {
  const cur = await currentSession();
  if (cur && !cur.s.impersonatedBy) await signOutEverywhere(cur.u.id);
  return NextResponse.redirect(new URL('/login', req.url), 303);
}
