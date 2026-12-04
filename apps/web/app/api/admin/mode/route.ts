import { NextResponse, type NextRequest } from 'next/server';
import { adminAudit, db, eq, members, sessions } from '@/lib/db';
import { currentSession } from '@/lib/auth';

/** Switch a "View as user" session between read-only and allowing changes. Logged either way. */
export async function POST(req: NextRequest) {
  const cur = await currentSession();
  if (!cur?.s.impersonatedBy) return new NextResponse('Not viewing as a user.', { status: 400 });
  const write = (await req.formData()).get('write') === '1';
  await db.update(sessions).set({ readOnly: !write }).where(eq(sessions.id, cur.s.id));
  const [m] = await db.select({ ws: members.workspaceId }).from(members).where(eq(members.userId, cur.u.id)).limit(1);
  await db.insert(adminAudit).values({ workspaceId: m?.ws ?? null, admin: cur.s.impersonatedBy, action: write ? 'impersonate.allow_changes' : 'impersonate.read_only', target: cur.u.id, before: { readOnly: cur.s.readOnly }, after: { readOnly: !write }, ip: req.headers.get('x-forwarded-for')?.split(',')[0] ?? null });
  const res = NextResponse.redirect(new URL(req.headers.get('referer') ?? '/app', req.url), 303);
  if (write) res.cookies.delete('fr_ro');
  else res.cookies.set('fr_ro', '1', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 3600 });
  return res;
}
