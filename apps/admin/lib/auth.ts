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
  const okPw = checkPassword(password, want.h); // always run, so timing doesn't show which part failed
  const step = await freshStep(code);
  if (!safeEqual(e, want.e) || !okPw || step === null) {
    await audit(e || 'unknown', 'login.fail');
    return 'Email, password or code is not right.';
  }
  await spendStep(step, e);
  const t = token(32);
  await db.insert(adminSessions).values({ id: sha256(t), email: e, ip, expiresAt: new Date(Date.now() + HOURS * 3_600_000) });
  (await cookies()).set(COOKIE, t, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: HOURS * 3600 });
  await audit(e, 'login');
  return null;
}

/** The authenticator step this code matches, if it's newer than the last one used. A code is good once. */
async function freshStep(code: string) {
  const step = totpStep(process.env.ADMIN_TOTP_SECRET ?? '', code);
  const [last] = await db.select().from(adminSettings).where(eq(adminSettings.key, 'totpLastStep'));
  return step !== null && step > Number(last?.value ?? 0) ? step : null;
}
const spendStep = (step: number, by: string) =>
  db.insert(adminSettings).values({ key: 'totpLastStep', value: step, updatedBy: by }).onConflictDoUpdate({ target: adminSettings.key, set: { value: step, updatedAt: new Date() } });

/* ---------- Keys page: a fresh authenticator code every time it's opened ---------- */
const UNLOCK_S = 30, NONCE_MIN = 10;

/** Code checked → the next view of the Keys page (within 30 s) opens it. 5 wrong codes in 15 minutes sign you out. */
export async function unlockKeys(code: string): Promise<string | null> {
  const a = await requireAdmin();
  const [{ n }] = await db.select({ n: count() }).from(adminAudit).where(and(eq(adminAudit.action, 'keys.unlock_fail'), eq(adminAudit.admin, a.email), gt(adminAudit.at, new Date(Date.now() - 15 * 60_000))));
  if (n >= 5) { await audit(a.email, 'keys.locked_out'); await signOut(); return 'locked'; }
  const step = await freshStep(code);
  if (step === null) {
    await audit(a.email, 'keys.unlock_fail');
    return totpStep(process.env.ADMIN_TOTP_SECRET ?? '', code) !== null ? 'That code was already used. Wait for the next one.' : 'That code is not right.';
  }
  await spendStep(step, a.email);
  await db.update(adminSessions).set({ keysUnlockUntil: new Date(Date.now() + UNLOCK_S * 1000) }).where(eq(adminSessions.id, a.sid));
  await audit(a.email, 'keys.unlock');
  return null;
}

/** Opening the page spends the unlock (so the next visit asks again) and gives this view one form token. */
export async function openKeys(): Promise<string | null> {
  const a = await requireAdmin();
  const [s] = await db.select().from(adminSessions).where(eq(adminSessions.id, a.sid));
  if (!s?.keysUnlockUntil || s.keysUnlockUntil < new Date()) return null;
  const nonce = token(24);
  await db.update(adminSessions).set({ keysUnlockUntil: null, keysNonce: sha256(nonce), keysNonceUntil: new Date(Date.now() + NONCE_MIN * 60_000) }).where(eq(adminSessions.id, a.sid));
  return nonce;
}

/** A save or remove from the opened page: its token must match and be under 10 minutes old. Re-arms one view so the page reloads open. */
export async function requireKeysToken(nonce: string) {
  const a = await requireAdmin();
  const [s] = await db.select().from(adminSessions).where(eq(adminSessions.id, a.sid));
  if (!s?.keysNonce || !s.keysNonceUntil || s.keysNonceUntil < new Date() || !safeEqual(s.keysNonce, sha256(nonce))) redirect('/keys?msg=' + encodeURIComponent('Enter a fresh code to change keys.'));
  await db.update(adminSessions).set({ keysUnlockUntil: new Date(Date.now() + UNLOCK_S * 1000), keysNonce: null, keysNonceUntil: null }).where(eq(adminSessions.id, a.sid));
  return a;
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
  return { email: s.email, ip, sid: s.id };
}

export const cleanSessions = () => db.delete(adminSessions).where(sql`${adminSessions.expiresAt} < now()`);
