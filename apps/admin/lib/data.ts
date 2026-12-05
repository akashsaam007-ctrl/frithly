import 'server-only';
export { mrrOf } from '@frithly/core';
import { DEFAULT_COSTS, costOf, type UnitCosts, type Units } from '@frithly/core';
import { and, companies, count, credits, db, gte, like, lt, monthKey, sql, usage, workspaces, eq, isNotNull } from './db';
import { getSetting } from './settings';

type WS = typeof workspaces.$inferSelect;
export const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); };
export const PAID = ['starter', 'pro', 'agency'];

/** Real spend saved by the worker every 6 hours (Anthropic admin key, LeadMagic balance). */
export interface RealCosts { month: string; anthropicUsd?: number; anthropicAt?: string; lmBalance?: number; lmUsed?: number; lmAt?: string; error?: string }

/**
 * Cost this month per workspace. With real totals for this month, each workspace's share of the real bill by usage;
 * otherwise your unit estimates (editable in Settings).
 */
export async function costsThisMonth(wsId?: string) {
  const unit = await getSetting<UnitCosts>('costs', DEFAULT_COSTS);
  const realRow = await getSetting<RealCosts | null>('realCosts', null);
  const ms = monthStart();
  // Totals need every workspace even when one is asked for, so shares add up to the real bill.
  const [u, phones, fits, spent] = await Promise.all([
    db.select().from(usage).where(eq(usage.month, monthKey())),
    db.select({ ws: credits.workspaceId, n: count() }).from(credits).where(and(like(credits.reason, 'Phone for%'), gte(credits.at, ms))).groupBy(credits.workspaceId),
    db.select({ ws: companies.workspaceId, n: count() }).from(companies).where(and(isNotNull(companies.fitCheckedAt), gte(companies.fitCheckedAt, ms))).groupBy(companies.workspaceId),
    db.select({ ws: credits.workspaceId, n: sql<number>`coalesce(-sum(${credits.delta}), 0)::int` }).from(credits).where(and(lt(credits.delta, 0), sql`${credits.reason} not like 'pack%'`, gte(credits.at, ms))).groupBy(credits.workspaceId),
  ]);
  const out = new Map<string, Units & { cost: number; real: boolean }>();
  const get = (id: string) => out.get(id) ?? out.set(id, { ai: 0, email: 0, phone: 0, fit: 0, credits: 0, cost: 0, real: false }).get(id)!;
  for (const r of u) { const o = get(r.workspaceId); o.ai = r.aiDrafts; o.email = r.paidLookups; }
  for (const r of phones) get(r.ws).phone = r.n;
  for (const r of fits) get(r.ws).fit = r.n;
  for (const r of spent) get(r.ws).credits = r.n;
  const all = [...out.values()];
  const real = realRow && realRow.month === monthKey() ? {
    anthropicUsd: realRow.anthropicUsd ?? 0, leadmagicUsd: (realRow.lmUsed ?? 0) * (unit.leadmagicCredit ?? 0),
    aiUnitsAll: all.reduce((a, x) => a + x.ai + x.fit, 0), creditsAll: all.reduce((a, x) => a + x.credits, 0),
  } : null;
  for (const o of all) { const c = costOf(o, unit, real); o.cost = c.usd; o.real = c.real; }
  if (wsId) for (const k of [...out.keys()]) if (k !== wsId) out.delete(k);
  return { rows: out, unit, real: realRow, isReal: !!real && (real.anthropicUsd > 0 || real.leadmagicUsd > 0) };
}

/** Counts by queue and state from the worker's queue tables. Empty if the worker never ran against this database. */
export async function queueStats() {
  try {
    return await db.execute<{ name: string; state: string; n: number; last_done: string | null; failed_24h: number; done_24h: number }>(sql`
      select name, state, count(*)::int as n,
        max(completed_on) filter (where state = 'completed') as last_done,
        count(*) filter (where state = 'failed' and completed_on > now() - interval '24 hours')::int as failed_24h,
        count(*) filter (where state = 'completed' and completed_on > now() - interval '24 hours')::int as done_24h
      from pgboss.job group by name, state`);
  } catch {
    return [];
  }
}

export async function failedJobs(limit = 60) {
  try {
    return await db.execute<{ id: string; name: string; created_on: string; completed_on: string | null; retry_count: number; output: { message?: string } | null; data: unknown }>(sql`
      select id, name, created_on, completed_on, retry_count, output, data from pgboss.job where state = 'failed' order by completed_on desc nulls last limit ${limit}`);
  } catch {
    return [];
  }
}

export const wsIntegrationErrors = (w: WS) => {
  const out: { name: string; error: string }[] = [];
  for (const [k, v] of Object.entries(w.integrations ?? {})) if (v && typeof v === 'object' && 'lastError' in v && v.lastError) out.push({ name: k, error: String(v.lastError) });
  if (w.crm?.lastError) out.push({ name: `CRM (${w.crm.provider})`, error: w.crm.lastError });
  return out;
};
