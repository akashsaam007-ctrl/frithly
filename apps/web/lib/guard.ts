import 'server-only';
import { headers } from 'next/headers';
import { db, hitLimit, securityEvents } from '@/lib/db';

/** The caller's IP as Vercel reports it (Vercel sets these headers itself). */
export async function clientIp() {
  const h = await headers();
  return (h.get('x-forwarded-for')?.split(',')[0] ?? h.get('x-real-ip') ?? '').trim() || 'unknown';
}

/** Count one use; false when over `max` in `windowSec`. Over-limit hits are logged once per window. */
export async function allow(key: string, max: number, windowSec: number, who: { workspaceId?: string; userId?: string } = {}) {
  const r = await hitLimit(db, key, max, windowSec);
  if (!r.ok && r.count === max + 1) await securityEvent('rate.limited', { ...who, detail: { key, max, windowSec } });
  return r.ok;
}

export async function securityEvent(kind: string, o: { workspaceId?: string | null; userId?: string | null; detail?: unknown } = {}) {
  await db.insert(securityEvents).values({ kind, workspaceId: o.workspaceId ?? null, userId: o.userId ?? null, ip: await clientIp().catch(() => null), detail: o.detail ?? null }).catch(() => undefined);
}

export const SLOW = 'Too many requests. Wait a few minutes and try again.';
