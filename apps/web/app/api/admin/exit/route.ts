import { NextResponse, type NextRequest } from 'next/server';
import { adminAudit, db, eq, members, sessions } from '@/lib/db';
import { currentSession } from '@/lib/auth';

/** End "View as user": the session is deleted and the founder goes back to the admin app. */
export async function POST(req: NextRequest) {
  const cur = await currentSession();
  if (cur?.s.impersonatedBy) {
    await db.delete(sessions).where(eq(sessions.id, cur.s.id));
    const [m] = await db.select({ ws: members.workspaceId }).from(members).where(eq(members.userId, cur.u.id)).limit(1);
  await db.insert(adminAudit).values({ workspaceId: m?.ws ?? null, admin: cur.s.impersonatedBy, action: 'impersonate.end', target: cur.u.id, ip: req.headers.get('x-forwarded-for')?.split(',')[0] ?? null });
  }
  const res = NextResponse.redirect(process.env.ADMIN_URL ?? new URL('/', req.url).toString(), 303);
  res.cookies.delete('fr_s');
  res.cookies.delete('fr_ro');
  return res;
}
