import { and, count, eq, gte, inArray, max, sql, type SQL } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as s from './schema';

/**
 * Per-workspace usage facts for the growth rules in @frithly/core (WsFacts has the same shape; this package must not
 * import core). A fixed number of grouped queries whatever the workspace count.
 */
export async function workspaceFacts(db: PgDatabase<PgQueryResultHKT, typeof s>, ids?: string[], now = new Date()) {
  const DAY = 86_400_000;
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const d14 = new Date(today.getTime() - 14 * DAY), d30 = new Date(now.getTime() - 30 * DAY), d60 = new Date(now.getTime() - 60 * DAY);
  const ms = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const only = (col: Parameters<typeof inArray>[0]): SQL | undefined => (ids ? inArray(col, ids) : undefined);
  if (ids && !ids.length) return [];

  const [wss, seen, views, billing, mbs, msgs, sentAll, meets, used, spent, packs, team] = await Promise.all([
    db.select().from(s.workspaces).where(only(s.workspaces.id)),
    db.select({ ws: s.members.workspaceId, at: max(s.users.lastSeenAt) }).from(s.members).innerJoin(s.users, eq(s.users.id, s.members.userId)).where(only(s.members.workspaceId)).groupBy(s.members.workspaceId),
    db.select({ ws: s.activity.workspaceId, day: sql<string>`to_char(${s.activity.at} at time zone 'UTC', 'YYYY-MM-DD')`, n: count() })
      .from(s.activity).where(and(gte(s.activity.at, d14), only(s.activity.workspaceId))).groupBy(s.activity.workspaceId, sql`2`),
    db.select({ ws: s.activity.workspaceId, n: count(), last: max(s.activity.at) }).from(s.activity)
      .where(and(gte(s.activity.at, d14), sql`${s.activity.path} like '/app/billing%'`, only(s.activity.workspaceId))).groupBy(s.activity.workspaceId),
    db.select({ ws: s.mailboxes.workspaceId, n: count() }).from(s.mailboxes).where(only(s.mailboxes.workspaceId)).groupBy(s.mailboxes.workspaceId),
    db.select({
      ws: s.messages.workspaceId,
      sent: sql<number>`count(*) filter (where ${s.messages.direction} = 'out')::int`,
      replies: sql<number>`count(*) filter (where ${s.messages.direction} = 'in' and coalesce(${s.messages.classification}, '') not in ('bounce', 'optout', 'auto'))::int`,
      bounced: sql<number>`count(*) filter (where ${s.messages.classification} = 'bounce')::int`,
    }).from(s.messages).where(and(gte(s.messages.at, d14), only(s.messages.workspaceId))).groupBy(s.messages.workspaceId),
    db.select({ ws: s.messages.workspaceId, n: count() }).from(s.messages).where(and(eq(s.messages.direction, 'out'), only(s.messages.workspaceId))).groupBy(s.messages.workspaceId),
    db.select({ ws: s.meetings.workspaceId, n: count() }).from(s.meetings).where(and(gte(s.meetings.startsAt, d30), only(s.meetings.workspaceId))).groupBy(s.meetings.workspaceId),
    db.select({ ws: s.usage.workspaceId, n: s.usage.opportunities }).from(s.usage).where(and(eq(s.usage.month, month), only(s.usage.workspaceId))),
    db.select({ ws: s.credits.workspaceId, n: sql<number>`coalesce(-sum(${s.credits.delta}), 0)::int` }).from(s.credits)
      .where(and(sql`${s.credits.delta} < 0`, sql`${s.credits.reason} not like 'pack%'`, gte(s.credits.at, ms), only(s.credits.workspaceId))).groupBy(s.credits.workspaceId),
    db.select({ ws: s.credits.workspaceId, n: count() }).from(s.credits).where(and(eq(s.credits.reason, 'pack'), gte(s.credits.at, d60), only(s.credits.workspaceId))).groupBy(s.credits.workspaceId),
    db.select({ ws: s.members.workspaceId, n: count() }).from(s.members).where(only(s.members.workspaceId)).groupBy(s.members.workspaceId),
  ]);

  const by = <T extends { ws: string }>(rows: T[]) => new Map(rows.map((r) => [r.ws, r]));
  const [mSeen, mBill, mMb, mMsg, mAll, mMeet, mUsed, mSpent, mPack, mTeam] = [seen, billing, mbs, msgs, sentAll, meets, used, spent, packs, team].map(by as never) as Map<string, any>[];
  const days = Array.from({ length: 15 }, (_, i) => new Date(today.getTime() - (14 - i) * DAY).toISOString().slice(0, 10));
  const daily = new Map<string, number[]>();
  for (const v of views) {
    const a = daily.get(v.ws) ?? daily.set(v.ws, Array(15).fill(0)).get(v.ws)!;
    const i = days.indexOf(v.day);
    if (i >= 0) a[i] = v.n;
  }
  return wss.map((w) => ({
    id: w.id,
    name: w.name,
    plan: w.plan,
    paying: !!w.billingSubscriptionId && ['starter', 'pro', 'agency'].includes(w.plan),
    trialEndsAt: w.trialEndsAt,
    createdAt: w.createdAt,
    addons: w.addons,
    ownerId: w.ownerId,
    suspended: !!w.suspended,
    lastSeen: (mSeen.get(w.id)?.at as Date | null) ?? null,
    daily: daily.get(w.id) ?? Array(15).fill(0),
    billingViews14: mBill.get(w.id)?.n ?? 0,
    lastBillingView: (mBill.get(w.id)?.last as Date | null) ?? null,
    mailboxes: mMb.get(w.id)?.n ?? 0,
    sentTotal: mAll.get(w.id)?.n ?? 0,
    sent14: mMsg.get(w.id)?.sent ?? 0,
    replies14: mMsg.get(w.id)?.replies ?? 0,
    bounced14: mMsg.get(w.id)?.bounced ?? 0,
    meetings30: mMeet.get(w.id)?.n ?? 0,
    companiesUsed: mUsed.get(w.id)?.n ?? 0,
    lookupsUsed: mSpent.get(w.id)?.n ?? 0,
    packsBought: mPack.get(w.id)?.n ?? 0,
    seatsUsed: mTeam.get(w.id)?.n ?? 1,
  }));
}
