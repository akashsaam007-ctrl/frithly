import { NextResponse, type NextRequest } from 'next/server';
import { activity, and, db, eq, isNull, lt, members, or, users } from '@/lib/db';
import { currentSession } from '@/lib/auth';

/** Page views inside the app, signed-in users only. ids in paths are folded so pages group together. */
export async function POST(req: NextRequest) {
  const cur = await currentSession();
  // The founder viewing as a user is not the user.
  if (!cur || cur.s.impersonatedBy) return new NextResponse(null, { status: 204 });
  const raw = String((await req.json().catch(() => ({})))?.p ?? '');
  if (!raw.startsWith('/app')) return new NextResponse(null, { status: 204 });
  const path = raw.split(/[?#]/)[0].replace(/\/[0-9a-f-]{36}(?=\/|$)/gi, '/:id').slice(0, 120);
  const [m] = await db.select({ ws: members.workspaceId }).from(members).where(eq(members.userId, cur.u.id)).limit(1);
  if (!m) return new NextResponse(null, { status: 204 });
  await db.insert(activity).values({ workspaceId: m.ws, userId: cur.u.id, path });
  await db.update(users).set({ lastSeenAt: new Date() })
    .where(and(eq(users.id, cur.u.id), or(isNull(users.lastSeenAt), lt(users.lastSeenAt, new Date(Date.now() - 10 * 60_000)))));
  return new NextResponse(null, { status: 204 });
}
