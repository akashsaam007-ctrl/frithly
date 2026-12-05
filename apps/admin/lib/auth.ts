import 'server-only';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { checkPassword, safeEqual, sha256, token, totpStep } from '@frithly/core';
import { adminAudit, adminSessions, adminSettings, and, count, db, eq, gt, sql } from './db';

const COOKIE = 'fa_s';
const HOURS = 8; // hard limit
const IDLE_MIN = 30;

/** Vercel sets these headers itself, so they can be trusted there; on another host, put it behind a proxy that does the same. */
export async function clientIp() {
  const h = await headers();
  return (h.get('x-forwarded-for')?.split(',')[0] ?? h.get('x-real-ip') ?? '').trim() || 'unknown';
}

/** ADMIN_IPS: comma-separated addresses allowed to open the admin app. Empty = any address (password + code still needed). */
export const ipAllowed = (ip: string) => {
  const list = (process.env.ADMIN_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return !list.length || list.includes(ip);
};

export async function audit(admin: string, action: string, o: { workspaceId?: string | null; target?: string | null; before?: unknown; after?: unknown } = {}) {
  await db.insert(adminAudit).values({ admin, action, workspaceId: o.workspaceId ?? null, target: o.target ?? null, before: o.before ?? null, after: o.after ?? null, ip: await clientIp() });
}

/** Email + password + authenticator code. 5 failures from one address lock it out for 15 minutes. */
export async function signIn(email: string, password: string, code: string): Promise<string | null> {
  const ip = await clientIp();
  if (!ipAllowed(ip)) return 'This address is not allowed.';
  const since = new Date(Date.now() - 15 * 60_000);
  const [{ n }] = await db.select({ n: count() }).from(adminAudit).where(and(eq(adminAudit.action, 'login.fail'), eq(adminAudit.ip, ip), gt(adminAudit.at, since)));
  // Also a cap across all addresses: forwarded IPs can be faked off Vercel, so rotating them doesn't buy more guesses.
  const [{ all }] = await db.select({ all: count() }).from(adminAudit).where(and(eq(adminAudit.action, 'login.fail'), gt(adminAudit.at, since)));
  if (n >= 5 || all >= 20) return 'Too many tries. Wait 15 minutes.';
  const want = { e: process.env.ADMIN_EMAIL ?? '', h: process.env.ADMIN_PASSWORD_HASH ?? '', t: process.env.ADMIN_TOTP_SECRET ?? '' };
  if (!want.e || !want.h || !want.t) return 'Admin sign-in is not set up. Run pnpm --filter @frithly/worker admin-setup.';
  const e = email.trim().toLowerCase();
  const step = totpStep(want.t, code);
  const okPw = checkPassword(password, want.h); // always run, so timing doesn't show which part failed
  // A code is good once: the last accepted step is kept so a seen code can't be replayed.
  const [last] = await db.select().from(adminSettings).where(eq(adminSettings.key, 'totpLastStep'));
  const fresh = step !== null && step > Number(last?.value ?? 0);
  if (!safeEqual(e, want.e) || !okPw || !fresh) {
    await audit(e || 'unknown', 'login.fail');
    return 'Email, password or code is not right.';
  }
  await db.insert(adminSettings).values({ key: 'totpLastStep', value: step, updatedBy: e }).onConflictDoUpdate({ target: adminSettings.key, set: { value: step, updatedAt: new Date() } });
  const t = token(32);
  await db.insert(adminSessions).values({ id: sha256(t), email: e, ip, expiresAt: new Date(Date.now() + HOURS * 3_600_000) });
  (await cookies()).set(COOKIE, t, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: HOURS * 3600 });
  await audit(e, 'login');
  return null;
}

export async function signOut() {
  const c = await cookies();
  const t = c.get(COOKIE)?.value;
  if (t) await db.delete(adminSessions).where(eq(adminSessions.id, sha256(t)));
  c.delete(COOKIE);
}

/** The signed-in founder, or a redirect to /login. Sessions end after 8 hours, or 30 idle minutes. */
export async function requireAdmin() {
  const t = (await cookies()).get(COOKIE)?.value;
  const ip = await clientIp();
  if (!t || !ipAllowed(ip)) redirect('/login');
  const now = new Date();
  const [s] = await db.select().from(adminSessions).where(and(eq(adminSessions.id, sha256(t)), gt(adminSessions.expiresAt, now), gt(adminSessions.lastSeen, new Date(now.getTime() - IDLE_MIN * 60_000))));
  if (!s || s.email !== (process.env.ADMIN_EMAIL ?? '').toLowerCase()) redirect('/login');
  if (now.getTime() - s.lastSeen.getTime() > 60_000) await db.update(adminSessions).set({ lastSeen: now }).where(eq(adminSessions.id, s.id));
  return { email: s.email, ip };
}

export const cleanSessions = () => db.delete(adminSessions).where(sql`${adminSessions.expiresAt} < now()`);
