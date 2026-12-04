import 'server-only';
import { cookies } from 'next/headers';
import { PLANS, SUBTYPES, planLimits, sha256, type PlanKey, type Subtype } from '@frithly/core';
import { and, companies, db, eq, monthKey, opportunities, previews, signals, sql, usage } from '@/lib/db';
import { todayIn } from '@/lib/ctx';
import { enqueue } from '@/lib/queue';

/** How many of the landing-page finds move into a new workspace. They count against the month's opportunities. */
export const PREVIEW_CARRY = 5;

/** The landing search's trigger names, as the workspace's signal types (so they score and show like any other). */
const SUBTYPE_OF: Record<string, Subtype> = { 'Funding round': 'FUNDING', 'New facility or expansion': 'REGIONAL', 'System change': 'MIGRATION', 'New sales leader': 'NEW_LEADER', 'New operations leader': 'NEW_LEADER', Acquisition: 'REGIONAL' };

/**
 * At the end of onboarding: the companies the visitor saw on the landing page become today's first opportunities,
 * then go through the usual enrichment (person, checked email, first email). Read once; the cookie is cleared.
 */
export async function carryPreview(wsId: string, plan: PlanKey, tz: string): Promise<number> {
  const jar = await cookies();
  const id = jar.get('frithly_preview')?.value;
  jar.delete('frithly_preview');
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return 0;
  const [p] = await db.select().from(previews).where(eq(previews.id, id));
  if (!p) return 0;
  const [u] = await db.select().from(usage).where(and(eq(usage.workspaceId, wsId), eq(usage.month, monthKey())));
  const room = Math.max(0, planLimits(plan in PLANS ? plan : 'trial').month - (u?.opportunities ?? 0));
  const today = todayIn(tz);
  let n = 0;
  for (const r of p.results) {
    if (n >= Math.min(PREVIEW_CARRY, room)) break;
    await db.insert(companies).values({ workspaceId: wsId, domain: r.domain, name: r.name, source: 'landing', tier: 'hot' }).onConflictDoNothing();
    const [co] = await db.select().from(companies).where(and(eq(companies.workspaceId, wsId), eq(companies.domain, r.domain)));
    if (!co) continue;
    const [taken] = await db.select({ id: opportunities.id }).from(opportunities).where(and(eq(opportunities.workspaceId, wsId), eq(opportunities.companyId, co.id))).limit(1);
    if (taken) continue;
    const [sig] = await db.insert(signals).values({
      workspaceId: wsId, companyId: co.id, type: r.signal === 'Funding round' ? 'funding' : 'news', label: r.signal, detail: r.title, url: r.url,
      subtype: SUBTYPE_OF[r.signal] ?? 'LAUNCH', category: SUBTYPES[SUBTYPE_OF[r.signal] ?? 'LAUNCH'].category, baseWeight: SUBTYPES[SUBTYPE_OF[r.signal] ?? 'LAUNCH'].weight,
      evidence: r.title, eventDate: new Date(r.at), verified: true, fingerprint: sha256(`landing:${wsId}:${r.url}`), meta: { source: r.source },
    }).onConflictDoNothing().returning();
    // promotedBy 'landing' keeps these out of the trial's drop count, so day one still gets its usual list too.
    // The landing note was written for the visitor's words; enrich rewrites it from their saved profile.
    const [opp] = await db.insert(opportunities).values({ workspaceId: wsId, companyId: co.id, signalId: sig?.id ?? null, score: 70, status: 'new', releasedOn: today, promotedBy: 'landing', activeSignals: 1, whyNow: r.why || null }).returning();
    await enqueue('enrich-opportunity', { oppId: opp.id }, opp.id).catch(() => null);
    n++;
  }
  if (n) await db.insert(usage).values({ workspaceId: wsId, month: monthKey(), opportunities: n })
    .onConflictDoUpdate({ target: [usage.workspaceId, usage.month], set: { opportunities: sql`${usage.opportunities} + ${n}` } });
  return n;
}

/** A paid plan picked on the landing page, read once. 'scale' is sold as Scale but keyed 'agency'. */
export async function pickedPlan(): Promise<'starter' | 'pro' | 'agency' | null> {
  const jar = await cookies();
  const v = jar.get('frithly_plan')?.value;
  jar.delete('frithly_plan');
  return v === 'starter' || v === 'pro' ? v : v === 'scale' ? 'agency' : null;
}
