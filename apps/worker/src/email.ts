/**
 * The one place the worker finds a work email: the finder chain plus what it needs around it —
 * the domain's memory, a monthly cap on paid lookups, provider order by real bounce rates,
 * and saving what was learned.
 */
import { and, companies, db, domainMail, eq, finderStats, monthKey, sql, usage, workspaces } from '@frithly/db';
import { PLANS, type PlanKey } from '@frithly/core';
import { findWorkEmail, type WorkEmail } from '@frithly/engine';
import { log } from './lib';

/** A source whose addresses bounce more than this, after enough sends, moves to the back of the line. */
const BOUNCE_LIMIT = 0.05;
const MIN_SENT = 50;

export async function demotedSources(): Promise<string[]> {
  const rows = await db.select().from(finderStats);
  return rows.filter((r) => r.sent >= MIN_SENT && r.bounced / r.sent > BOUNCE_LIMIT).map((r) => r.source);
}

/** Paid tries a workspace may use this month: its companies plus its lookup credits, with 20% room for retries. */
export function paidCap(ws: typeof workspaces.$inferSelect) {
  const plan = PLANS[(ws.plan as PlanKey)] ?? PLANS.trial;
  const extra = 250 * (ws.addons?.opportunities ?? 0);
  return Math.ceil((plan.month + extra + plan.lookupCredits) * 1.2);
}

export async function findEmailFor(name: string, co: typeof companies.$inferSelect): Promise<WorkEmail> {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, co.workspaceId));
  const [cache] = await db.select().from(domainMail).where(eq(domainMail.domain, co.domain));
  const [u] = await db.select({ n: usage.paidLookups }).from(usage).where(and(eq(usage.workspaceId, co.workspaceId), eq(usage.month, monthKey())));
  const left = ws ? paidCap(ws) - (u?.n ?? 0) : 0;
  const r = await findWorkEmail(name, co.domain, {
    cache: cache ?? {},
    companySize: co.size,
    maxPaid: Math.max(0, Math.min(2, left)),
    demoted: await demotedSources(),
  });

  if (r.paidTries) {
    await db.insert(usage).values({ workspaceId: co.workspaceId, month: monthKey(), paidLookups: r.paidTries })
      .onConflictDoUpdate({ target: [usage.workspaceId, usage.month], set: { paidLookups: sql`${usage.paidLookups} + ${r.paidTries}` } });
  }
  const l = r.learned;
  if (l.mx !== undefined || l.pattern || l.catchAll !== undefined) {
    const v = { mx: l.mx !== undefined ? l.mx : cache?.mx ?? null, catchAll: l.catchAll ?? cache?.catchAll ?? null, pattern: l.pattern ?? cache?.pattern ?? null };
    await db.insert(domainMail).values({ domain: co.domain, ...v }).onConflictDoUpdate({ target: domainMail.domain, set: { ...v, checkedAt: new Date() } });
  }
  if (r.email) await countSource(r.source, 'found');
  log('email', 'lookup', { domain: co.domain, status: r.status, confidence: r.confidence, source: r.source, paid: r.paidTries, trail: r.trail });
  return r;
}

export async function countSource(source: string | null | undefined, field: 'found' | 'sent' | 'bounced') {
  if (!source || ['skip', 'off', 'none', 'team page', 'manual', 'import'].includes(source)) return;
  const col = { found: finderStats.found, sent: finderStats.sent, bounced: finderStats.bounced }[field];
  await db.insert(finderStats).values({ source, [field]: 1 })
    .onConflictDoUpdate({ target: finderStats.source, set: { [field]: sql`${col} + 1`, updatedAt: new Date() } });
}
