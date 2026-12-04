import { NextResponse, type NextRequest } from 'next/server';
import { sha256, token } from '@frithly/core';
import { adminAudit, adminImpersonations, and, db, eq, gt, isNull, sessions } from '@/lib/db';

/** "View as user": spends a one-time ticket from the admin app and opens a 1-hour, read-only session as that user. */
export async function GET(req: NextRequest) {
  const t = req.nextUrl.searchParams.get('t') ?? '';
  const [tk] = await db.update(adminImpersonations).set({ usedAt: new Date() })
    .where(and(eq(adminImpersonations.id, sha256(t)), isNull(adminImpersonations.usedAt), gt(adminImpersonations.expiresAt, new Date())))
    .returning();
  if (!tk) return new NextResponse('This link has expired or was already used. Start again from the admin app.', { status: 410 });
  const s = token(32), hour = 3600;
  await db.insert(sessions).values({ id: sha256(s), userId: tk.userId, expiresAt: new Date(Date.now() + hour * 1000), impersonatedBy: tk.admin, readOnly: true });
  await db.insert(adminAudit).values({ admin: tk.admin, action: 'impersonate.start', workspaceId: tk.workspaceId, target: tk.userId, after: { readOnly: true }, ip: req.headers.get('x-forwarded-for')?.split(',')[0] ?? null });
  const res = NextResponse.redirect(new URL('/app', req.url));
  const opts = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge: hour };
  res.cookies.set('fr_s', s, opts);
  res.cookies.set('fr_ro', '1', opts);
  const key = process.env.TEASER_PREVIEW_KEY;
  if (key) res.cookies.set('fr_preview', key, opts); // gets past the teaser while it's on
  return res;
}
