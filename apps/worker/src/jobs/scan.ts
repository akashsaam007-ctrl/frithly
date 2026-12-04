import {
  and, asc, companies, count, db, desc, drafts, enrollments, eq, fetchCache, gt, gte, inArray, isNull, jobPostings, lt, max, ne, or, opportunities, orgs, signals, snapshots, sql, workspaces,
} from '@frithly/db';
import {
  DEFAULT_GATE, MAX_LIFE, PLANS, SECURITY_GATEWAYS, SUBTYPES, classifySubdomain, evaluate, headcountDrop, hiringSurge, isBackOffice, isRepost, jobSignals, matchesRoles, newLocations, sha256, stackMentions,
  type Candidate, type Subtype,
} from '@frithly/core';
import { type AtsRef, certSubdomains, detectAts, jobDetail, dnsState, fetchJobs, githubStack, hnLaunches, companyNews, scanSite, triageSignals } from '@frithly/engine';
import { cached, log } from '../lib';

const ACTIVE_PLANS = ['trial', 'starter', 'pro', 'agency'] as const;

/** Companies not scanned in the last 24 hours, oldest first. */
/** How often each tier is re-scanned: hot = something is happening, warm = good fit and quiet, cold = weak fit or long quiet. */
export const TIER_HOURS = { hot: 24, warm: 72, cold: 24 * 14 } as const;
const PRIORITY_PLANS = (Object.keys(PLANS) as (keyof typeof PLANS)[]).filter((k) => PLANS[k].priority);

export async function dueCompanies(limit = 50) {
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000);
  const due = or(
    isNull(companies.lastScannedAt),
    and(eq(companies.tier, 'hot'), lt(companies.lastScannedAt, ago(TIER_HOURS.hot))),
    // Pro and Scale: priority checks, hot companies every 12 hours.
    and(eq(companies.tier, 'hot'), inArray(workspaces.plan, PRIORITY_PLANS), lt(companies.lastScannedAt, ago(TIER_HOURS.hot / 2))),
    and(eq(companies.tier, 'warm'), lt(companies.lastScannedAt, ago(TIER_HOURS.warm))),
    and(eq(companies.tier, 'cold'), lt(companies.lastScannedAt, ago(TIER_HOURS.cold))),
  );
  return db
    .select({ id: companies.id })
    .from(companies)
    .innerJoin(workspaces, eq(workspaces.id, companies.workspaceId))
    // fit = 'no' is never watched; null (the user's own list) and maybe/yes are.
    .where(and(due, or(isNull(companies.fit), ne(companies.fit, 'no')), inArray(workspaces.plan, [...ACTIVE_PLANS]), eq(companies.isAgency, false)))
    .orderBy(asc(companies.lastScannedAt))
    .limit(limit);
}

/** Delta memory. Returns the previous payload when content changed, `unchanged` otherwise. First sight stores a baseline. */
async function snapshot<T>(companyId: string, source: string, payload: T): Promise<{ status: 'first' | 'changed' | 'unchanged'; prev?: T; prevAt?: Date }> {
  const hash = sha256(JSON.stringify(payload));
  const [last] = await db.select().from(snapshots).where(and(eq(snapshots.companyId, companyId), eq(snapshots.source, source))).orderBy(desc(snapshots.capturedAt)).limit(1);
  if (last?.hash === hash) return { status: 'unchanged' };
  await db.insert(snapshots).values({ companyId, source, hash, payload: payload as unknown });
  return last ? { status: 'changed', prev: last.payload as T, prevAt: last.capturedAt } : { status: 'first' };
}

async function lastSnapshotAt(companyId: string, source: string) {
  const [last] = await db.select({ at: snapshots.capturedAt }).from(snapshots).where(and(eq(snapshots.companyId, companyId), eq(snapshots.source, source))).orderBy(desc(snapshots.capturedAt)).limit(1);
  return last?.at ?? null;
}

const CAREFUL_BOARDS = new Set(['adp', 'adp_wfn', 'workday', 'paylocity', 'ukg', 'icims']);
/** Learned weights, times 1.3 for reasons the user boosted. */
const withBoost = (t: Record<string, number> = {}, boosted: string[] = []) => ({ ...t, ...Object.fromEntries(boosted.map((k) => [k, (t[k] ?? 1) * 1.3])) });
const daysSince = (d: Date | null) => (d ? (Date.now() - d.getTime()) / 86_400_000 : Infinity);

export async function scanCompany(companyId: string) {
  const [co] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!co) return;
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, co.workspaceId));
  if (!ws) return;
  const profile = ws.profile;
  const cands: Candidate[] = [];
  const now = new Date();
  const patch: Partial<typeof companies.$inferInsert> = { lastScannedAt: now };
  const add = (subtype: Subtype, evidence: string, o: Partial<Candidate> = {}) =>
    cands.push({ subtype, evidence, eventDate: o.eventDate ?? now, fingerprint: o.fingerprint ?? `${subtype}:${sha256(evidence).slice(0, 16)}`, needsTriage: o.needsTriage ?? false, meta: o.meta, url: o.url });

  // The shared pool already knows this one is a staffing agency (another workspace's scan found out).
  const [org] = await db.select({ ats: orgs.ats, isAgency: orgs.isAgency }).from(orgs).where(eq(orgs.domain, co.domain));
  if (org?.isAgency) { await db.update(companies).set({ isAgency: true, lastScannedAt: now }).where(eq(companies.id, co.id)); return; }

  /* A. Job boards: track every post, then read titles and descriptions. */
  let jobStack: string[] = [];
  let ats = co.ats ?? org?.ats ?? null;
  if (!ats) ats = await cached(`ats:${co.domain}`, 24 * 7, () => detectAts(co.domain, co.name !== co.domain ? co.name : undefined), true);
  if (ats && !co.ats) patch.ats = ats;
  // Careful platforms (ADP, Workday, Paylocity, UKG, iCIMS) are read at most every 3 days per company.
  const careful = ats && CAREFUL_BOARDS.has(ats.provider) && daysSince(await lastSnapshotAt(co.id, 'ats_read')) < 3;
  // A board we can't read right now (blocked, paused, over its limit) is unknown, not empty: skip it this scan.
  const jobs = ats && !careful ? await cached(`jobs:${ats.provider}:${ats.slug}`, 6, () => fetchJobs(ats as AtsRef)).catch((e) => { log('scan', 'job board unreadable', { company: co.domain, error: String(e) }); return null; }) : null;
  if (ats && jobs) await db.insert(snapshots).values({ companyId: co.id, source: 'ats_read', hash: String(Date.now()), payload: { n: jobs.length } });
  if (ats && jobs) {
    const known = await db.select().from(jobPostings).where(eq(jobPostings.companyId, co.id));
    const byExt = new Map(known.map((k) => [k.extId, k]));
    // Boards that list titles only: read the full post for new roles worth reading (8 per scan at most).
    const worth = jobs.filter((j) => !j.text && !byExt.has(j.id) && (matchesRoles(j.title, profile?.hiringRoles ?? []) || isBackOffice(j.title))).slice(0, 8);
    for (const j of worth) {
      const d = await cached(`job:${ats.provider}:${ats.slug}:${j.id}`, 24 * 7, () => jobDetail(ats as AtsRef, j)).catch(() => null);
      if (d) { j.text = d.text; j.postedAt ??= d.postedAt; }
    }
    const closed = known.filter((k) => k.closedAt).map((k) => ({ title: k.title, closedAt: k.closedAt! }));
    const live = new Set<string>();
    for (const j of jobs) {
      live.add(j.id);
      const prev = byExt.get(j.id);
      const firstSeen = prev?.firstSeen ?? (j.postedAt && j.postedAt < now ? j.postedAt : now);
      // A board with no dates, read for the first time: these roles were already open, so don't call them new.
      const baseline = !j.postedAt && !prev && !known.length;
      const postedAt = j.postedAt ?? (baseline ? new Date(now.getTime() - 30 * 86_400_000) : undefined);
      if (!prev) {
        await db.insert(jobPostings).values({ companyId: co.id, extId: j.id, title: j.title, location: j.location, url: j.url, textHash: sha256(j.text ?? ''), postedAt: j.postedAt, firstSeen }).onConflictDoNothing();
        const repost = known.length ? isRepost(j.title, closed, now) : null;
        if (repost) add('STALE_ROLE', `“${repost.title}” closed and reposted as “${j.title}”`, { fingerprint: `STALE_ROLE:repost:${j.id}`, meta: { title: j.title }, url: j.url });
      } else {
        await db.update(jobPostings).set({ lastSeen: now, closedAt: null, title: j.title }).where(eq(jobPostings.id, prev.id));
      }
      cands.push(...jobSignals({ id: j.id, title: j.title, text: j.text, location: j.location, firstSeen, postedAt }, {
        competitors: profile?.competitors ?? [], roles: profile?.hiringRoles ?? [], sizeBand: co.size, now, url: j.url,
      }));
    }
    // Tools named across open job posts: kept on the company, and a newly named system is a signal.
    jobStack = [...new Set(jobs.flatMap((j) => stackMentions(`${j.title}. ${j.text ?? ''}`)))].sort();
    if (jobStack.length) patch.tech = [...new Set([...(co.tech ?? []), ...jobStack])];
    const st = await snapshot(co.id, 'job_stack', { tools: jobStack });
    const added = st.status === 'changed' ? jobStack.filter((t) => !(st.prev?.tools ?? []).includes(t)) : [];
    if (added.length) add('TECH_ADOPTION', `Job posts now mention ${added.join(', ')}`, { fingerprint: `TECH_ADOPTION:jobs:${added.join(',')}`, meta: { tools: added.join(', ') } });

    // Hiring surge, counted only on roles whose start we know (a date on the board, or seen appearing).
    const seen = jobs.map((j) => ({ title: j.title, seenAt: j.postedAt ?? byExt.get(j.id)?.firstSeen ?? (known.length ? now : null) }))
      .filter((x): x is { title: string; seenAt: Date } => !!x.seenAt);
    const surge = hiringSurge(seen, jobs.length, now);
    if (surge) add('HIRING_SURGE', surge.evidence, { fingerprint: `HIRING_SURGE:${now.toISOString().slice(0, 7)}:${surge.family ?? 'all'}`, meta: { family: surge.family ?? '' } });

    // A role in a city they've never hired in before.
    if (known.length) {
      for (const l of newLocations(jobs.filter((j) => !byExt.has(j.id)).map((j) => j.location), known.map((k) => k.location ?? ''))) {
        add('REGIONAL', `First role posted in ${l}`, { fingerprint: `REGIONAL:job:${sha256(l.toLowerCase()).slice(0, 12)}`, meta: { location: l } });
      }
    }

    const gone = known.filter((k) => !k.closedAt && !live.has(k.extId)).map((k) => k.id);
    if (gone.length) await db.update(jobPostings).set({ closedAt: now }).where(inArray(jobPostings.id, gone));

    // Layoff proxy: open roles fell more than 40% within 14 days.
    const history = await db.select().from(snapshots).where(and(eq(snapshots.companyId, co.id), eq(snapshots.source, 'ats_count'), gte(snapshots.capturedAt, new Date(now.getTime() - 14 * 86_400_000))));
    const drop = headcountDrop(history.map((h) => ({ count: (h.payload as { count: number }).count, at: h.capturedAt })), jobs.length, now);
    if (drop) add('HEADCOUNT_DROP', `Open roles fell from ${drop.peak} to ${drop.current} in two weeks`, { fingerprint: `HEADCOUNT_DROP:${now.toISOString().slice(0, 10)}` });
    await snapshot(co.id, 'ats_count', { count: jobs.length });
  }

  /* B. Website: pricing changes, site problems, GitHub org discovery. */
  const site = await cached(`site:${co.domain}`, 10, async () => {
    const r = await scanSite(co.domain);
    // Counted per real fetch, not per workspace: three failed reads in a row retire it from the pool.
    await db.insert(orgs).values({ domain: co.domain, failCount: r.ok ? 0 : 1 })
      .onConflictDoUpdate({ target: orgs.domain, set: { failCount: r.ok ? 0 : sql`${orgs.failCount} + 1` } });
    return r;
  });
  if (site.ok) {
    if (site.name && co.name === co.domain) patch.name = site.name;
    if (!co.githubOrg && site.githubOrg) patch.githubOrg = site.githubOrg;
    if (site.pricingHash) {
      const s = await snapshot(co.id, 'pricing', site.pricingHash);
      if (s.status === 'changed') add('PRICING_CHANGE', 'Pricing page changed since the last check', { url: `https://${co.domain}/pricing` });
    }
    if (!co.siteHash && site.problems.length) add('SITE_HEALTH', site.problems.join('; '), { fingerprint: `SITE_HEALTH:${sha256(site.problems.join('|')).slice(0, 12)}`, url: `https://${co.domain}` });
    patch.siteHash = site.hash;
    patch.tech = [...new Set([...site.tech, ...jobStack])];
  }

  /* C. DNS: vendor verifications added or removed, mail gateway and outbound senders. Baseline on first sight. */
  const dnsNow = await cached(`dns:${co.domain}`, 10, () => dnsState(co.domain));
  if (dnsNow) {
    const s = await snapshot(co.id, 'dns', dnsNow);
    if (s.status === 'changed' && s.prev) {
      for (const v of dnsNow.vendors.filter((x) => !s.prev!.vendors.includes(x))) add('TECH_ADOPTION', `Added ${v} domain verification`, { meta: { tool: v } });
      for (const v of s.prev.vendors.filter((x) => !dnsNow.vendors.includes(x))) add('TECH_REMOVAL', `Removed ${v} domain verification`, { meta: { tool: v } });
      if (dnsNow.mx !== s.prev.mx && SECURITY_GATEWAYS.includes(dnsNow.mx)) add('SECURITY_GATEWAY', `Mail moved from ${s.prev.mx} to ${dnsNow.mx}`);
      const newSenders = dnsNow.spf.filter((x) => !s.prev!.spf.includes(x) && /sendgrid|mailgun|mandrill|outreach|salesloft|hubspot|mailchimp|amazonses|apollo|instantly|lemlist/i.test(x));
      if (newSenders.length) add('OUTBOUND_INFRA', `New email senders authorised: ${newSenders.join(', ')}`);
    }
  }

  /* D. Certificates (every 3 days): new subdomains like sso., status., api., eu. */
  if (daysSince(await lastSnapshotAt(co.id, 'ssl')) >= 3) {
    const subs = await cached(`ssl:${co.domain}`, 24, () => certSubdomains(co.domain));
    const s = await snapshot(co.id, 'ssl', subs.map((x) => x.name).sort());
    const prev = new Set(s.prev ?? []);
    for (const sub of subs) {
      // On first sight only genuinely recent ones count; after that, anything new since the last check.
      const fresh = s.status === 'first' ? daysSince(sub.firstSeen) <= 21 : s.status === 'changed' && !prev.has(sub.name);
      const t = fresh ? classifySubdomain(sub.name, co.domain) : null;
      if (t) add(t, `New subdomain ${sub.name}`, { eventDate: sub.firstSeen, fingerprint: `${t}:${sub.name}`, meta: { subdomain: sub.name } });
    }
  }

  /* E. GitHub (weekly): notable SDKs and clouds added or removed in public repos. */
  const gh = patch.githubOrg ?? co.githubOrg;
  if (gh && daysSince(await lastSnapshotAt(co.id, 'github')) >= 7) {
    const st = await cached(`github:${gh}`, 72, () => githubStack(gh));
    if (st) {
      const s = await snapshot(co.id, 'github', st.tools);
      if (s.status === 'changed' && s.prev) {
        for (const t of st.tools.filter((x) => !s.prev!.includes(x))) add('TECH_ADOPTION', `Started using ${t} in their public code`, { meta: { tool: t } });
        for (const t of s.prev.filter((x) => !st.tools.includes(x))) add('TECH_REMOVAL', `Stopped using ${t} in their public code`, { meta: { tool: t } });
      }
    }
  }

  /* F. News: one search per company, at most daily for hot companies and every 3 days otherwise. Hacker News launches. */
  const name = patch.name ?? co.name;
  if (daysSince(await lastSnapshotAt(co.id, 'news_read')) >= (co.tier === 'hot' ? 1 : 3)) {
    const news = await cached(`news:${co.domain}`, 10, () => companyNews(name, co.domain));
    if (news) {
      await db.insert(snapshots).values({ companyId: co.id, source: 'news_read', hash: String(Date.now()), payload: { n: news.length } });
      for (const n of news.slice(0, 8)) {
        add(n.subtype, n.title, { eventDate: n.at, fingerprint: `${n.subtype}:news:${sha256(n.url).slice(0, 16)}`, needsTriage: true, meta: { title: n.title, source: n.source }, url: n.url });
      }
    }
  }
  for (const h of (await cached(`hn:${co.domain}`, 10, () => hnLaunches(name, co.domain))).slice(0, 2)) add('LAUNCH', h.title, { eventDate: h.at, fingerprint: `LAUNCH:${h.url}`, url: h.url });

  await db.update(companies).set(patch).where(eq(companies.id, co.id));
  // Keep the shared pool current: alive, its board, its tools.
  const alive = site.ok || !!jobs;
  await db.insert(orgs).values({ domain: co.domain, name: patch.name ?? co.name, ats: ats ?? null, tech: patch.tech ?? co.tech ?? [], source: 'scan', lastSeen: alive ? now : null })
    .onConflictDoUpdate({ target: orgs.domain, set: { ...(ats ? { ats } : {}), ...(alive ? { lastSeen: now } : {}) } });

  /* Save. Only rows that are new (by fingerprint) go to triage, so unchanged companies cost nothing. */
  const fresh: { id: string; subtype: Subtype; evidence: string; source: string }[] = [];
  for (const c of cands) {
    const d = SUBTYPES[c.subtype];
    const [row] = await db.insert(signals).values({
      workspaceId: co.workspaceId, companyId: co.id, type: d.category.toLowerCase(), label: d.label, detail: c.evidence.slice(0, 500), url: c.url,
      fingerprint: c.fingerprint, category: d.category, subtype: c.subtype, evidence: c.evidence.slice(0, 1000), eventDate: c.eventDate,
      baseWeight: d.weight, verified: c.needsTriage ? null : true, meta: c.meta,
    }).onConflictDoNothing().returning({ id: signals.id });
    if (row && c.needsTriage) fresh.push({ id: row.id, subtype: c.subtype, evidence: c.evidence, source: c.fingerprint.includes(':news:') ? 'news headline' : 'job post' });
  }
  // A headline or post judged once is judged for every workspace: same company, same text, same verdict.
  const tKey = (f: { evidence: string }) => `triage:${co.domain}:${sha256(f.evidence).slice(0, 24)}`;
  const judged = fresh.length ? new Map((await db.select().from(fetchCache).where(inArray(fetchCache.key, fresh.map(tKey)))).map((r) => [r.key, (r.payload as { v: boolean }).v])) : new Map<string, boolean>();
  for (const f of fresh) if (judged.has(tKey(f))) await db.update(signals).set({ verified: judged.get(tKey(f)) }).where(eq(signals.id, f.id));
  const todo = fresh.filter((f) => !judged.has(tKey(f)));
  if (todo.length && process.env.ANTHROPIC_API_KEY) {
    const t = await triageSignals({ name, domain: co.domain, about: site.ok ? `${site.name ?? ''}: ${site.text.slice(0, 300)}` : undefined }, todo);
    for (const v of t.verdicts) {
      const f = todo.find((x) => x.id === v.id);
      if (!f) continue;
      await db.update(signals).set({ verified: !!v.verified }).where(eq(signals.id, v.id));
      await db.insert(fetchCache).values({ key: tKey(f), payload: { v: !!v.verified } }).onConflictDoNothing();
    }
    if (t.staffingAgency) {
      await db.update(companies).set({ isAgency: true }).where(eq(companies.id, co.id));
      await db.update(orgs).set({ isAgency: true }).where(eq(orgs.domain, co.domain));
      await db.insert(signals).values({ workspaceId: co.workspaceId, companyId: co.id, type: 'disqualifier', label: SUBTYPES.STAFFING_AGENCY.label, fingerprint: 'STAFFING_AGENCY', category: 'DISQUALIFIER', subtype: 'STAFFING_AGENCY', evidence: 'Job posts are for undisclosed clients', eventDate: now, baseWeight: 0, verified: true }).onConflictDoNothing();
    }
  }

  const e = await evaluateCompany(co.id);
  await retier(co);
  log('scan', 'company scanned', { domain: co.domain, candidates: cands.length, triaged: fresh.length, score: e?.score, promote: e?.promotedBy, suppressed: e?.suppressed });
}

/** Hot while something is happening (a live signal in 30 days), cold when a weak fit stays quiet for 60, warm otherwise. */
async function retier(co: typeof companies.$inferSelect) {
  const [recent] = await db.select({ n: count() }).from(signals)
    .where(and(eq(signals.companyId, co.id), ne(signals.category, 'DISQUALIFIER'), or(isNull(signals.verified), eq(signals.verified, true)), gt(signals.seenAt, new Date(Date.now() - 30 * 86_400_000))));
  const [ever] = await db.select({ last: max(signals.seenAt) }).from(signals).where(eq(signals.companyId, co.id));
  const quietDays = (Date.now() - (ever?.last ?? co.createdAt).getTime()) / 86_400_000;
  const tier = recent.n > 0 ? 'hot' : co.fit === 'maybe' && quietDays > 60 ? 'cold' : 'warm';
  if (tier !== co.tier) await db.update(companies).set({ tier }).where(eq(companies.id, co.id));
}

/**
 * Score a company from its verified signals and keep its opportunity in step:
 * promote it into the pool, update it, drop it from the pool, or reopen it after cooldown.
 */
export async function evaluateCompany(companyId: string) {
  const [co] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!co) return null;
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, co.workspaceId));
  const since = new Date(Date.now() - Math.max(DEFAULT_GATE.windowDays, MAX_LIFE) * 86_400_000);
  const rows = await db.select().from(signals).where(and(eq(signals.companyId, co.id), gte(signals.eventDate, since)));
  const off = new Set(ws?.prefs?.unwatched ?? []);
  const ev = evaluate(
    rows.filter((r) => r.subtype && !off.has(r.subtype)).map((r) => ({ id: r.id, subtype: r.subtype as Subtype, eventDate: r.eventDate!, verified: r.verified, evidence: r.evidence, meta: r.meta ?? undefined })),
    { gate: ws?.profile?.gate, cooldownUntil: co.cooldownUntil, multipliers: withBoost(ws?.prefs?.tuning?.subtypes, ws?.prefs?.boosted) },
  );
  const top = ev.active[0]?.id ?? null;
  const manual = opp0Manual(await db.select({ p: opportunities.promotedBy }).from(opportunities).where(and(eq(opportunities.workspaceId, co.workspaceId), eq(opportunities.companyId, co.id))));
  const vals = { score: ev.score, signalId: top, activeSignals: ev.active.length, combo: ev.combo?.name ?? null, promotedBy: manual ? 'manual' : ev.promotedBy, evaluatedAt: new Date() };
  const [opp] = await db.select().from(opportunities).where(and(eq(opportunities.workspaceId, co.workspaceId), eq(opportunities.companyId, co.id)));

  if (!opp) {
    if (ev.promote) await db.insert(opportunities).values({ workspaceId: co.workspaceId, companyId: co.id, ...vals }).onConflictDoNothing();
  } else if (opp.status === 'new' && !opp.releasedOn) {
    // Hand-picked lookups stay whatever their score; signal-picked ones must keep passing the gate.
    if (ev.promote || manual) await db.update(opportunities).set(vals).where(eq(opportunities.id, opp.id));
    else await db.delete(opportunities).where(eq(opportunities.id, opp.id)); // fell below the gate or suppressed
  } else if (['new', 'saved'].includes(opp.status)) {
    await db.update(opportunities).set({ ...vals, signalId: top ?? opp.signalId }).where(eq(opportunities.id, opp.id));
  } else if (['lost', 'skipped'].includes(opp.status) && ev.promote) {
    // Cooldown is over (evaluate checks it) and a fresh stack qualified: start again.
    await db.delete(drafts).where(eq(drafts.opportunityId, opp.id));
    await db.delete(enrollments).where(eq(enrollments.opportunityId, opp.id));
    await db.update(opportunities).set({ ...vals, status: 'new', releasedOn: null, contactId: null, persona: null, hypothesis: null, angle: null, whyNow: null }).where(eq(opportunities.id, opp.id));
  }
  return ev;
}

/** Daily: re-score the unreleased pool so decay pushes stale accounts out before the list is picked. */
export async function rescorePool(workspaceId: string) {
  const pool = await db.select({ c: opportunities.companyId }).from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.status, 'new'), isNull(opportunities.releasedOn)));
  for (const p of pool) await evaluateCompany(p.c);
}

const opp0Manual = (r: { p: string | null }[]) => r[0]?.p === 'manual';
