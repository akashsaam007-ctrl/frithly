import { and, companies, count, db, eq, exclusions, gte, inArray, opportunities, orgs, signals, workspaces } from '@frithly/db';
import type { IcpTrigger, Profile, Prefs } from '@frithly/db/types';
import {
  addressText, canonicalDomain, classifyFit, companiesInHeadlines, defaultTriggers, discoverHiring, hasAI, headlineSubject, normDomain, normName,
  proposeTriggers, resolveDomain, ruleFit, scanSite, searchNews, similarCompanies, siteRank, tooBigFor, ycCandidates, type IcpBrief,
} from '@frithly/engine';
import { PLANS, SUBTYPES, type PlanKey } from '@frithly/core';
import { log } from '../lib';
import { poolCandidates } from './pool';

/**
 * The self-filling list. Once a day per workspace: turn the ICP into trigger searches, find the
 * companies in the news for them (plus startup directories and, with a key, companies hiring the
 * user's roles), resolve each to one domain, skip what's known or excluded, and queue a fit check.
 * Companies that pass are watched; companies found through a trigger start hot.
 */

/** Fit checks per day when the user hasn't set a number. */
const PER_DAY: Record<string, number> = { trial: 25, starter: 60, pro: 150, agency: 300 };
const STARTUP_INDUSTRIES = /saas|fintech|developer|security|data|healthtech|ai\b/i;

export function icpBrief(p: Profile, prefs?: Prefs): IcpBrief {
  return { offer: p.offer, industries: p.industries, sizes: p.sizes, countries: p.countries, titles: p.titles, keywords: p.keywords, avoid: prefs?.tuning?.avoid };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** The ICP's trigger searches: AI-proposed (or templates without AI), refreshed monthly; the user's on/off choices are kept. */
export async function ensureTriggers(ws: typeof workspaces.$inferSelect): Promise<IcpTrigger[]> {
  const p = ws.profile!;
  const fresh = p.triggersAt && Date.now() - new Date(p.triggersAt).getTime() < 30 * 86_400_000;
  if (p.triggers?.length && fresh) return p.triggers;
  const brief = icpBrief(p, ws.prefs);
  const proposed = hasAI() ? await proposeTriggers(brief).catch(() => []) : [];
  const list = (proposed.length ? proposed : defaultTriggers(brief)).map((t) => ({ id: slug(t.label), label: t.label, query: t.query, enabled: true }));
  const off = new Set((p.triggers ?? []).filter((t) => !t.enabled).map((t) => t.id));
  const merged = list.map((t) => ({ ...t, enabled: !off.has(t.id) }));
  await db.update(workspaces).set({ profile: { ...p, triggers: merged, triggersAt: new Date().toISOString() } }).where(eq(workspaces.id, ws.id));
  return merged;
}

interface Candidate { name: string; domain?: string; via: string; source: 'trigger' | 'directory' | 'hiring' | 'lookalike' | 'pool'; hot: boolean; raise?: { at: Date; amount: number | null; url: string | null } }

async function triggerCandidates(triggers: IcpTrigger[], perRun = 6): Promise<Candidate[]> {
  const on = triggers.filter((t) => t.enabled).sort(() => Math.random() - 0.5).slice(0, perRun);
  const seen = new Set<string>();
  const items: { title: string; url: string; label: string }[] = [];
  for (const t of on) {
    for (const h of await searchNews(t.query, 14).catch(() => [])) {
      const k = h.title.toLowerCase().slice(0, 90);
      if (!seen.has(k)) { seen.add(k); items.push({ title: h.title, url: h.url, label: t.label }); }
    }
  }
  const names: (string | null)[] = items.map(() => null);
  if (hasAI() && items.length) {
    for (let i = 0; i < items.length; i += 40) {
      const batch = items.slice(i, i + 40);
      for (const x of await companiesInHeadlines(batch.map((b) => b.title)).catch(() => [])) if (batch[x.i]) names[i + x.i] = x.company;
    }
  } else items.forEach((it, i) => { names[i] = headlineSubject(it.title); });
  const found = items.flatMap((it, i) => (names[i] ? [{ name: names[i]!, label: it.label, via: `${it.label}: ${it.title}`, source: 'trigger' as const, hot: true }] : []));
  // Take turns across triggers so one busy search can't use up the day's budget.
  const byLabel = new Map<string, typeof found>();
  for (const f of found) byLabel.set(f.label, [...(byLabel.get(f.label) ?? []), f]);
  const out: Candidate[] = [];
  for (let i = 0; out.length < found.length; i++) for (const list of byLabel.values()) if (list[i]) out.push(list[i]);
  return out;
}

export async function discoverForWorkspace(wsId: string, enqueueFit: (companyId: string) => Promise<unknown>) {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, wsId));
  if (!ws?.profile) return;
  const budget = ws.prefs.discoveryPerDay ?? PER_DAY[ws.plan] ?? 25;
  const since = new Date(); since.setUTCHours(0, 0, 0, 0);
  const [done] = await db.select({ n: count() }).from(companies)
    .where(and(eq(companies.workspaceId, ws.id), inArray(companies.source, ['trigger', 'directory', 'hiring', 'lookalike', 'pool']), gte(companies.createdAt, since)));
  let room = budget - done.n;
  if (room <= 0) return;

  const brief = icpBrief(ws.profile, ws.prefs);
  const triggers = await ensureTriggers(ws);
  const cands: Candidate[] = await triggerCandidates(triggers);
  if (ws.profile.industries.some((i) => STARTUP_INDUSTRIES.test(i))) {
    for (const c of await ycCandidates(brief, 80).catch(() => [])) cands.push({ name: c.name, domain: c.domain, via: c.why, source: 'directory', hot: false });
  }
  // Lookalikes of companies that replied, booked a meeting or became a deal.
  if (hasAI() && PLANS[ws.plan as PlanKey]?.lookalikes) {
    const wins = await db.select({ name: companies.name, domain: companies.domain, about: orgs.summary }).from(opportunities)
      .innerJoin(companies, eq(companies.id, opportunities.companyId)).leftJoin(orgs, eq(orgs.domain, companies.domain))
      .where(and(eq(opportunities.workspaceId, ws.id), inArray(opportunities.status, ['replied', 'meeting', 'won']))).limit(8);
    for (const name of await similarCompanies(brief, wins.map((w) => ({ name: w.name, domain: w.domain, about: w.about ?? undefined }))).catch(() => [])) {
      cands.push({ name, via: `Similar to ${wins.map((w) => w.name).slice(0, 3).join(', ')}`, source: 'lookalike', hot: false });
    }
  }
  if (process.env.THEIRSTACK_API_KEY && ws.profile.hiringRoles.length) {
    for (const f of await discoverHiring(ws.profile.hiringRoles, ws.profile.countries, 40).catch(() => [])) {
      cands.push({ name: f.name, domain: f.domain, via: `Hiring: ${f.jobTitle}`, source: 'hiring', hot: true });
    }
  }

  // What this workspace already has or never wants.
  const have = await db.select({ domain: companies.domain, name: companies.name }).from(companies).where(eq(companies.workspaceId, ws.id));
  const haveDomains = new Set(have.map((h) => h.domain));
  const haveNames = new Set(have.map((h) => normName(h.name)));
  const excluded = new Set((await db.select({ d: exclusions.domain }).from(exclusions).where(eq(exclusions.workspaceId, ws.id))).map((x) => x.d));
  if (ws.website) excluded.add(normDomain(ws.website));

  // Fresh raises from the shared pool (SEC Form D): up to 30% of the day, ahead of directories and lookalikes.
  const pool = (await poolCandidates(ws.profile.countries, new Set([...haveDomains, ...excluded]), Math.ceil(room * 0.3))).map((o): Candidate => ({
    name: o.name ?? o.domain, domain: o.domain, source: 'pool', hot: true,
    via: `${o.fundingAmount ? `Raised $${(o.fundingAmount / 1e6).toFixed(o.fundingAmount < 1e7 ? 1 : 0)}M` : 'Filed to raise a private round'} (SEC Form D, ${o.fundedAt!.toISOString().slice(0, 10)})`,
    raise: { at: o.fundedAt!, amount: o.fundingAmount, url: o.fundingUrl },
  }));

  let added = 0, unresolved = 0, skipped = 0;
  // Trigger news fills at most 70% of the day, so directories and lookalikes always get a turn.
  let triggerRoom = Math.ceil(room * 0.7);
  const others = [...pool, ...cands.filter((c) => c.source !== 'trigger')];
  const ordered = [...cands.filter((c) => c.source === 'trigger'), ...others];
  for (const c of ordered) {
    if (room <= 0) break;
    if (c.source === 'trigger' && triggerRoom <= 0) continue;
    const n = normName(c.name);
    if (!n || haveNames.has(n)) { skipped++; continue; }
    haveNames.add(n);
    let domain = c.domain ? normDomain(c.domain) : '';
    if (!domain) domain = (await resolveDomain(c.name, ws.profile.countries).catch(() => null))?.domain ?? '';
    if (!domain) { unresolved++; continue; }
    // Aliases (acme.io → acme.com) collapse into one company.
    const cached = (await db.select().from(orgs).where(eq(orgs.domain, domain)))[0];
    if (cached?.canonical) domain = cached.canonical;
    else if (!cached) {
      const canon = await canonicalDomain(domain).catch(() => null);
      if (canon && canon.domain !== domain) {
        await db.insert(orgs).values({ domain, canonical: canon.domain }).onConflictDoNothing();
        domain = canon.domain;
      }
    }
    if (haveDomains.has(domain) || excluded.has(domain)) { skipped++; continue; }
    // Enterprise giants for a mid-market ICP: not added at all, so they don't use up the budget.
    if (tooBigFor(ws.profile.sizes, await siteRank(domain))) { skipped++; continue; }
    haveDomains.add(domain);
    const [row] = await db.insert(companies).values({
      workspaceId: ws.id, domain, name: c.name, source: c.source, discoveredVia: c.via.slice(0, 300), tier: c.hot ? 'hot' : 'warm',
    }).onConflictDoNothing().returning({ id: companies.id });
    if (row && c.raise) {
      const d = SUBTYPES.FUNDING;
      await db.insert(signals).values({ workspaceId: ws.id, companyId: row.id, type: d.category.toLowerCase(), label: d.label, detail: c.via, url: c.raise.url, fingerprint: `FUNDING:formd:${c.raise.at.toISOString().slice(0, 10)}`,
        category: d.category, subtype: 'FUNDING', evidence: c.via, eventDate: c.raise.at, baseWeight: d.weight, verified: true, meta: { source: 'SEC Form D' } }).onConflictDoNothing();
    }
    if (row) { await enqueueFit(row.id); added++; room--; if (c.source === 'trigger') triggerRoom--; }
  }
  log('discover', 'workspace', { ws: ws.id, candidates: cands.length, added, unresolved, skipped });
}

/** Read the site once (shared cache for 30 days), judge fit for this workspace, and watch it unless it's a clear no. */
export async function checkFit(companyId: string, enqueueScan: (companyId: string) => Promise<unknown>) {
  const [co] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!co) return;
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, co.workspaceId));
  if (!ws?.profile) return;

  let [org] = await db.select().from(orgs).where(eq(orgs.domain, co.domain));
  if (org?.retiredReason?.startsWith('Blocked by Frithly')) {
    await db.update(companies).set({ fit: 'no', fitReasons: org.retiredReason, fitCheckedAt: new Date() }).where(eq(companies.id, co.id));
    return;
  }
  if (!org?.summary || Date.now() - org.checkedAt.getTime() > 30 * 86_400_000) {
    const site = await scanSite(co.domain);
    const values = { domain: co.domain, name: site.name || co.name, summary: site.text.slice(0, 4000), tech: site.tech, siteOk: site.ok, checkedAt: new Date() };
    [org] = await db.insert(orgs).values(values).onConflictDoUpdate({ target: orgs.domain, set: values }).returning();
  }
  const brief = icpBrief(ws.profile, ws.prefs);
  const text = org.summary ?? '';
  let verdict: { fit: 'yes' | 'maybe' | 'no'; reasons: string; industry?: string; country?: string; size?: string; model?: string };
  if (!org.siteOk) verdict = { fit: 'maybe', reasons: 'Website did not load for our reader, so fit is unknown' };
  else if (hasAI()) verdict = (await classifyFit(brief, { name: co.name, domain: co.domain, siteText: text, extra: co.discoveredVia ?? undefined }).catch(() => null)) ?? ruleFit(brief, co.domain, text);
  else {
    verdict = ruleFit(brief, co.domain, text);
    if (verdict.fit !== 'no' && !verdict.country) {
      const more = await addressText(co.domain).catch(() => '');
      if (more) verdict = ruleFit(brief, co.domain, `${text} ${more}`);
    }
    // A one-word name found in the news could be another company with the same name: never better than maybe without AI.
    if (verdict.fit === 'yes' && co.source === 'trigger' && normName(co.name).split(' ').length === 1) verdict = { ...verdict, fit: 'maybe', reasons: `${verdict.reasons}; one-word name, check it's the right company` };
  }
  await db.update(orgs).set({ industry: verdict.industry || org.industry, country: verdict.country || org.country, size: verdict.size && verdict.size !== 'unknown' ? verdict.size : org.size, model: verdict.model ?? org.model }).where(eq(orgs.domain, co.domain));
  await db.update(companies).set({
    fit: verdict.fit, fitReasons: verdict.reasons.slice(0, 300), fitCheckedAt: new Date(),
    industry: co.industry ?? (verdict.industry || null), country: co.country ?? (verdict.country || null), size: co.size ?? (verdict.size && verdict.size !== 'unknown' ? verdict.size : null),
    tier: verdict.fit === 'no' || !org.siteOk ? 'cold' : co.tier,
  }).where(eq(companies.id, co.id));
  if (verdict.fit !== 'no') await enqueueScan(co.id);
  log('discover', 'fit', { domain: co.domain, fit: verdict.fit, reasons: verdict.reasons });
}

/** Every active workspace, once a day. */
export async function discoverAll(enqueueWorkspace: (wsId: string) => Promise<unknown>) {
  const all = await db.select({ id: workspaces.id }).from(workspaces).where(inArray(workspaces.plan, ['trial', 'starter', 'pro', 'agency']));
  for (const w of all) await enqueueWorkspace(w.id);
}
