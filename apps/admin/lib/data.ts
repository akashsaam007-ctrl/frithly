import 'server-only';
import { ADDONS, PLANS, type PlanKey } from '@frithly/core';
import { and, companies, count, credits, db, gte, like, monthKey, sql, usage, workspaces, eq, isNotNull } from './db';
import { DEFAULT_COSTS, getSetting, type Costs } from './settings';

type WS = typeof workspaces.$inferSelect;
export const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); };
export const PAID = ['starter', 'pro', 'agency'];

/** List-price monthly revenue: plan plus paid add-ons (free extras and Stripe discounts not counted). */
export function mrrOf(w: Pick<WS, 'plan' | 'stripeSubscriptionId' | 'addons' | 'bonus'>) {
  if (!PAID.includes(w.plan) || !w.stripeSubscriptionId) return 0;
  let n = PLANS[w.plan as PlanKey].usd ?? 0;
  for (const [k, q] of Object.entries(w.addons)) n += (ADDONS[k as keyof typeof ADDONS]?.usd ?? 0) * Math.max(0, q - (w.bonus[k] ?? 0));
  return n;
}

/**
 * Estimated cost this month per workspace, from what it used: AI drafts, paid email lookups, phones found, fit checks.
 * shortcut: unit costs are your own estimates (editable on Overview); scanning and hosting are not counted.
 */
export async function costsThisMonth(wsId?: string) {
  const c = await getSetting<Costs>('costs', DEFAULT_COSTS);
  const ms = monthStart();
  const byWs = wsId ? (col: Parameters<typeof eq>[0]) => eq(col, wsId) : () => undefined;
  const [u, phones, fits] = await Promise.all([
    db.select().from(usage).where(and(eq(usage.month, monthKey()), byWs(usage.workspaceId))),
    db.select({ ws: credits.workspaceId, n: count() }).from(credits).where(and(like(credits.reason, 'Phone for%'), gte(credits.at, ms), byWs(credits.workspaceId))).groupBy(credits.workspaceId),
    db.select({ ws: companies.workspaceId, n: count() }).from(companies).where(and(isNotNull(companies.fitCheckedAt), gte(companies.fitCheckedAt, ms), byWs(companies.workspaceId))).groupBy(companies.workspaceId),
  ]);
  const out = new Map<string, { ai: number; email: number; phone: number; fit: number; cost: number }>();
  const get = (id: string) => out.get(id) ?? out.set(id, { ai: 0, email: 0, phone: 0, fit: 0, cost: 0 }).get(id)!;
  for (const r of u) { const o = get(r.workspaceId); o.ai = r.aiDrafts; o.email = r.paidLookups; }
  for (const r of phones) get(r.ws).phone = r.n;
  for (const r of fits) get(r.ws).fit = r.n;
  for (const o of out.values()) o.cost = o.ai * c.aiDraft + o.email * c.emailLookup + o.phone * c.phoneFound + o.fit * c.fitCheck;
  return { rows: out, unit: c };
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
