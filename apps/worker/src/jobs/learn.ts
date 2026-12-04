import { and, companies, db, eq, inArray, opportunities, orgs, signals, workspaces } from '@frithly/db';
import { PLANS, tuneSubtypes, type Outcome, type PlanKey } from '@frithly/core';
import { log } from '../lib';

const GOOD = ['replied', 'meeting', 'won'] as const;
const BAD = ['nofit', 'lost'] as const;

/**
 * Nightly, per workspace: learn which signals lead to replies and meetings (weight multipliers) and
 * what kind of company the user keeps rejecting (passed to the fit check). Smoothed and bounded in core.
 */
export async function learnWorkspace(wsId: string) {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, wsId));
  if (!ws) return;
  const opps = await db.select({ companyId: opportunities.companyId, status: opportunities.status }).from(opportunities)
    .where(and(eq(opportunities.workspaceId, ws.id), inArray(opportunities.status, [...GOOD, ...BAD])));
  if (!opps.length) return;
  const ids = opps.map((o) => o.companyId);
  const sigs = await db.select({ companyId: signals.companyId, subtype: signals.subtype }).from(signals)
    .where(and(inArray(signals.companyId, ids), eq(signals.verified, true)));
  const byCo = new Map<string, string[]>();
  for (const s of sigs) if (s.subtype) byCo.set(s.companyId, [...(byCo.get(s.companyId) ?? []), s.subtype]);
  const outcomes: Outcome[] = opps.map((o) => ({ subtypes: byCo.get(o.companyId) ?? [], good: (GOOD as readonly string[]).includes(o.status) }));
  // Monthly re-tuning is a Pro and Scale feature; other plans keep neutral weights.
  const plan = PLANS[ws.plan as PlanKey];
  const last = ws.prefs.tuning?.tunedAt ? new Date(ws.prefs.tuning.tunedAt) : null;
  const fresh = !!plan?.retune && (!last || Date.now() - last.getTime() >= 28 * 86_400_000);
  const subtypes = !plan?.retune ? {} : fresh ? tuneSubtypes(outcomes) : ws.prefs.tuning?.subtypes ?? {};
  const tunedAt = fresh ? new Date().toISOString() : ws.prefs.tuning?.tunedAt;

  // "Not a fit" companies, described briefly, so the fit check can avoid more of the same.
  const rejected = await db.select({ name: companies.name, domain: companies.domain, industry: companies.industry, summary: orgs.summary }).from(companies)
    .leftJoin(orgs, eq(orgs.domain, companies.domain))
    .where(and(eq(companies.workspaceId, ws.id), inArray(companies.id, opps.filter((o) => o.status === 'nofit').map((o) => o.companyId))));
  const avoid = rejected.slice(-15).map((r) => `${r.name}${r.industry ? ` (${r.industry})` : ''}${r.summary ? `: ${r.summary.slice(0, 80)}` : ''}`);

  await db.update(workspaces).set({ prefs: { ...ws.prefs, tuning: { subtypes, avoid, updatedAt: new Date().toISOString(), tunedAt } } }).where(eq(workspaces.id, ws.id));
  log('learn', 'workspace', { ws: ws.id, outcomes: outcomes.length, tuned: Object.keys(subtypes).length, avoid: avoid.length });
}

export async function learnAll() {
  for (const w of await db.select({ id: workspaces.id }).from(workspaces).where(inArray(workspaces.plan, ['trial', 'starter', 'pro', 'agency']))) {
    await learnWorkspace(w.id).catch((e) => log('learn', 'failed', { ws: w.id, error: String(e) }));
  }
}
