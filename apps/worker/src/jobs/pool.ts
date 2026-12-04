import { and, db, desc, eq, fetchCache, gte, inArray, isNull, lt, notLike, or, orgs } from '@frithly/db';
import { formDFilings, normDomain, resolveDomain } from '@frithly/engine';
import { log } from '../lib';

/**
 * The shared company pool (the `orgs` table): every company any workspace watches, plus new US
 * companies from yesterday's SEC Form D filings. Workspaces draw fresh raises from it during discovery.
 */

const DAY = 86_400_000;

/** Read the last few days of Form D filings not read yet (catches up after downtime; weekends have none). */
export async function ingestFormD(now = new Date(), days = 4, perDay = 250) {
  for (let i = days; i >= 1; i--) {
    const day = new Date(now.getTime() - i * DAY);
    const key = `formd:${day.toISOString().slice(0, 10)}`;
    if ((await db.select({ k: fetchCache.key }).from(fetchCache).where(eq(fetchCache.key, key))).length) continue;
    const filings = await formDFilings(day);
    if (!filings) { log('pool', 'EDGAR unreadable, will retry', { day: key }); continue; }
    let added = 0, unresolved = 0;
    for (const f of filings.slice(0, perDay)) {
      const hit = await resolveDomain(f.name, ['United States']).catch(() => null);
      if (!hit) { unresolved++; continue; }
      const domain = normDomain(hit.domain);
      const raise = { fundedAt: f.filedAt, fundingAmount: f.amount === null ? null : Math.min(f.amount, 2_000_000_000), fundingUrl: f.url };
      await db.insert(orgs).values({ domain, name: hit.name || f.name, industry: f.industry, country: f.state ? 'United States' : null, source: 'sec_form_d', ...raise })
        .onConflictDoUpdate({ target: orgs.domain, set: raise });
      added++;
    }
    await db.insert(fetchCache).values({ key, payload: { v: { filings: filings.length, added, unresolved } } }).onConflictDoNothing();
    log('pool', 'form D', { day: key, filings: filings.length, added, unresolved });
  }
}

/** Pool companies that raised in the last 90 days, newest first, in the workspace's countries, not already known to it. */
export async function poolCandidates(countries: string[], skip: Set<string>, limit: number) {
  if (limit <= 0) return [];
  const rows = await db.select().from(orgs).where(and(
    eq(orgs.status, 'active'), eq(orgs.isAgency, false), isNull(orgs.canonical), or(isNull(orgs.siteOk), eq(orgs.siteOk, true)),
    gte(orgs.fundedAt, new Date(Date.now() - 90 * DAY)),
    countries.length ? or(inArray(orgs.country, countries), isNull(orgs.country)) : undefined,
  )).orderBy(desc(orgs.fundedAt)).limit(limit + skip.size);
  return rows.filter((r) => !skip.has(r.domain)).slice(0, limit);
}

/** Retire what isn't worth watching: sites down three reads running, staffing agencies, Form D finds gone quiet for a year. */
export async function poolUpkeep(now = new Date()) {
  const retire = (reason: string, where: ReturnType<typeof and>) =>
    db.update(orgs).set({ status: 'retired', retiredReason: reason }).where(and(eq(orgs.status, 'active'), where)).returning({ d: orgs.domain });
  const down = await retire('site down', gte(orgs.failCount, 3));
  const agency = await retire('staffing agency', eq(orgs.isAgency, true));
  const quiet = await retire('quiet', and(eq(orgs.source, 'sec_form_d'), lt(orgs.fundedAt, new Date(now.getTime() - 365 * DAY)), or(isNull(orgs.lastSeen), lt(orgs.lastSeen, new Date(now.getTime() - 180 * DAY)))));
  // A site that came back is active again.
  await db.update(orgs).set({ status: 'active', retiredReason: null }).where(and(eq(orgs.retiredReason, 'site down'), lt(orgs.failCount, 3)));
  // Fetch results older than a month are never read again; Form D day markers stay so days aren't re-read.
  await db.delete(fetchCache).where(and(lt(fetchCache.fetchedAt, new Date(now.getTime() - 30 * DAY)), notLike(fetchCache.key, 'formd:%')));
  log('pool', 'upkeep', { down: down.length, agency: agency.length, quiet: quiet.length });
}

export async function poolDaily() {
  await ingestFormD();
  await poolUpkeep();
}
