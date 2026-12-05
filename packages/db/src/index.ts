import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import { eq, sql } from 'drizzle-orm';

export * from './schema';
export { schema };
export { and, asc, count, countDistinct, desc, eq, gt, gte, ilike, inArray, isNull, isNotNull, like, lt, lte, max, ne, notLike, or, sql, sum } from 'drizzle-orm';

const g = globalThis as unknown as { __frithlySql?: postgres.Sql };

export function client() {
  if (!g.__frithlySql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    g.__frithlySql = postgres(url, { max: Number(process.env.DB_POOL ?? 5), prepare: false });
  }
  return g.__frithlySql;
}

export const db = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
  get(_t, p) {
    const real = ((g as { __frithlyDb?: ReturnType<typeof drizzle<typeof schema>> }).__frithlyDb ??= drizzle(client(), { schema }));
    return Reflect.get(real, p, real);
  },
});

export type DB = typeof db;

export const monthKey = (d = new Date()) => d.toISOString().slice(0, 7);
export type { SQL } from 'drizzle-orm';

/* ---------- Lookup balance (shared by the customer app and the admin app) ---------- */
const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); };

/**
 * Lookup credits left (pass the plan's monthly credits; planLimits lives in core, which this package must not import): the plan's monthly credits (used first, reset each month) plus credit packs (never expire).
 * Each month, whatever spending went past the monthly credits came out of packs.
 */
export async function lookupBalance(ws: typeof schema.workspaces.$inferSelect, monthlyCredits: number, q: Pick<typeof db, 'select'> = db) {
  const lim = { lookupCredits: monthlyCredits };
  const trial = ws.plan === 'trial' || ws.plan === 'expired';
  const rows = await q.select({
    month: sql<string>`to_char(${schema.credits.at}, 'YYYY-MM')`,
    spent: sql<number>`coalesce(sum(${schema.credits.delta}) filter (where ${schema.credits.reason} not like 'pack%'),0)::int`,
    packs: sql<number>`coalesce(sum(${schema.credits.delta}) filter (where ${schema.credits.reason} like 'pack%'),0)::int`,
  }).from(schema.credits).where(eq(schema.credits.workspaceId, ws.id)).groupBy(sql`1`);
  const thisMonth = trial ? null : monthStart().toISOString().slice(0, 7);
  // shortcut: past months are measured against today's plan size; plan changes mid-history shift pack balances slightly.
  const over = (spent: number) => Math.max(0, -(lim.lookupCredits + spent));
  const packsBought = rows.reduce((a, r) => a + r.packs, 0);
  const now = trial ? rows.reduce((a, r) => a + r.spent, 0) : rows.find((r) => r.month === thisMonth)?.spent ?? 0;
  const pastOver = trial ? 0 : rows.filter((r) => r.month < thisMonth!).reduce((a, r) => a + over(r.spent), 0);
  const packs = Math.max(0, packsBought - pastOver - over(now));
  const monthly = Math.max(0, lim.lookupCredits + now);
  return { left: monthly + packs, total: lim.lookupCredits, monthly, packs };
}


export { workspaceFacts } from './facts';
export { AiCapReached, DEFAULT_AI_CAPS, hitLimit, makeAiMeter } from './limits';
