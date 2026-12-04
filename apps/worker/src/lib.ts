import { adminSettings, and, contacts, db, enrollments, eq, fetchCache, inArray, isNull, messages, opportunities, or, sql, suppressions, usage, monthKey, workspaces } from '@frithly/db';
import { DEFAULT_WINDOW, type Window } from '@frithly/core';

export const log = (scope: string, msg: string, extra?: unknown) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), scope, msg, ...(extra ? { extra } : {}) }));

export async function isSuppressed(workspaceId: string, email: string) {
  const e = email.toLowerCase();
  const domain = e.split('@')[1] ?? '';
  const r = await db
    .select({ id: suppressions.id })
    .from(suppressions)
    .where(and(
      or(eq(suppressions.workspaceId, workspaceId), isNull(suppressions.workspaceId)),
      or(eq(suppressions.email, e), eq(suppressions.email, `@${domain}`)),
    ))
    .limit(1);
  return r.length > 0;
}

/** Add to the workspace do-not-contact list, and to the global list when `global` is true. */
export async function suppress(workspaceId: string, email: string, reason: string, global = false) {
  const e = email.toLowerCase();
  await db.insert(suppressions).values({ workspaceId, email: e, reason }).onConflictDoNothing();
  if (global) await db.insert(suppressions).values({ workspaceId: null, email: e, reason }).onConflictDoNothing();
}

export async function bumpUsage(workspaceId: string, field: 'opportunities' | 'lookups' | 'aiDrafts', n = 1) {
  const col = { opportunities: usage.opportunities, lookups: usage.lookups, aiDrafts: usage.aiDrafts }[field];
  await db
    .insert(usage)
    .values({ workspaceId, month: monthKey(), [field]: n })
    .onConflictDoUpdate({ target: [usage.workspaceId, usage.month], set: { [field]: sql`${col} + ${n}` } });
}

export function windowOf(ws: typeof workspaces.$inferSelect): Window {
  const s = ws.sending;
  if (!s) return DEFAULT_WINDOW;
  return { tz: s.tz || 'UTC', days: s.days?.length ? s.days : DEFAULT_WINDOW.days, startHour: s.startHour ?? 8, endHour: s.endHour ?? 17 };
}

/** Today's date (YYYY-MM-DD) in the given time zone. */
export const todayIn = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());

/**
 * Erase a person everywhere in Frithly (a "delete my data" reply, or a request to privacy@).
 * Their contact records go; a global do-not-contact entry stays, because it's the only way to keep the promise.
 */
export async function erasePerson(email: string, reason = 'erasure request') {
  const e = email.toLowerCase();
  const found = await db.select({ id: contacts.id }).from(contacts).where(sql`lower(${contacts.email}) = ${e}`);
  const ids = found.map((c) => c.id);
  if (ids.length) {
    // Stop their sequences first: deleting the contact clears the link we find them by.
    const opps = await db.select({ id: opportunities.id }).from(opportunities).where(inArray(opportunities.contactId, ids));
    if (opps.length) await db.update(enrollments).set({ status: 'stopped', stoppedReason: 'erasure request', nextRunAt: null }).where(inArray(enrollments.opportunityId, opps.map((o) => o.id)));
    await db.delete(contacts).where(inArray(contacts.id, ids));
  }
  // Message history keeps the thread, minus their address and their words.
  await db.update(messages).set({ fromAddr: '[erased]', body: '' }).where(sql`lower(${messages.fromAddr}) = ${e}`);
  await db.update(messages).set({ toAddr: '[erased]' }).where(sql`lower(${messages.toAddr}) = ${e}`);
  await db.insert(suppressions).values({ workspaceId: null, email: e, reason }).onConflictDoNothing();
  log('privacy', 'person erased', { contacts: ids.length });
  return ids.length;
}

/**
 * Data retention: contacts found a year ago who never replied and never became a conversation are deleted.
 * People who engaged stay, because the customer has a live relationship with them.
 */
export async function pruneUnengaged(days = 365) {
  const before = new Date(Date.now() - days * 86_400_000);
  const gone = await db.delete(contacts).where(sql`${contacts.createdAt} < ${before.toISOString()}
    and not exists (select 1 from ${messages} m where m.direction = 'in' and ${contacts.email} is not null and lower(m.from_addr) = lower(${contacts.email}))
    and not exists (select 1 from ${opportunities} o where o.contact_id = ${contacts.id} and o.status in ('replied','meeting','won'))`).returning({ id: contacts.id });
  if (gone.length) log('privacy', 'old unengaged contacts deleted', { n: gone.length });
  return gone.length;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
/**
 * Shared fetch cache: one fetch per key per TTL, reused by every workspace that watches the same company.
 * Throws are never cached; null is cached only with keepNull (a real "nothing there", not a failed read).
 */
export async function cached<T>(key: string, ttlHours: number, fn: () => Promise<T>, keepNull = false): Promise<T> {
  const [hit] = await db.select().from(fetchCache).where(eq(fetchCache.key, key));
  if (hit && Date.now() - hit.fetchedAt.getTime() < ttlHours * 3_600_000) {
    // jsonb turns Dates into strings: bring them back.
    return JSON.parse(JSON.stringify((hit.payload as { v: T }).v), (_k, v) => (typeof v === 'string' && ISO.test(v) ? new Date(v) : v));
  }
  const v = await fn();
  if (v != null || keepNull) {
    const row = { key, payload: { v } as unknown, fetchedAt: new Date() };
    await db.insert(fetchCache).values(row).onConflictDoUpdate({ target: fetchCache.key, set: row });
  }
  return v;
}

/** A switch set from the admin app (admin_settings), read fresh each run. */
export async function adminSetting<T>(key: string, fallback: T): Promise<T> {
  const [r] = await db.select().from(adminSettings).where(eq(adminSettings.key, key));
  return (r?.value as T) ?? fallback;
}
export interface SendingSwitch { all?: boolean; providers?: string[]; reason?: string }
