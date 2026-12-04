/** Shared pool: Form D ingestion, workspaces drawing fresh raises, upkeep. Real Postgres, web stubbed. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const DB = process.env.TEST_DATABASE_URL;
if (DB && !/test/.test(DB)) throw new Error('TEST_DATABASE_URL must point at a database with "test" in its name; these tests wipe it.');
const d = DB ? describe : describe.skip;

const NOW = new Date('2026-12-04T09:00:00Z');
const doc = `<edgarSubmission><primaryIssuer><cik>0001999999</cik><entityName>Acme Robotics, Inc.</entityName><issuerAddress><stateOrCountry>TX</stateOrCountry></issuerAddress></primaryIssuer>
<offeringData><industryGroup><industryGroupType>Other Technology</industryGroupType></industryGroup><typeOfFiling><newOrAmendment><isAmendment>false</isAmendment></newOrAmendment></typeOfFiling>
<offeringSalesAmounts><totalOfferingAmount>5000000</totalOfferingAmount><totalAmountSold>3200000</totalAmountSold></offeringSalesAmounts></offeringData></edgarSubmission>`;
const urls: string[] = [];
function fakeFetch(url: string): Response {
  urls.push(url);
  const u = new URL(url);
  if (u.host === 'www.sec.gov' && u.pathname.endsWith('form.20261203.idx'))
    return new Response('D           Acme Robotics, Inc.                                           1999999     20261203    edgar/data/1999999/0001999999-26-000001.txt\nD           Seed Ventures Fund I, LP                                      1888888     20261203    edgar/data/1888888/0001888888-26-000002.txt\n');
  if (u.host === 'www.sec.gov' && u.pathname.endsWith('/primary_doc.xml')) return new Response(doc);
  if (u.host === 'autocomplete.clearbit.com') return Response.json([{ name: 'Acme Robotics', domain: 'acmerobotics.test' }]);
  return new Response('not found', { status: 404 });
}

d('shared pool', () => {
  let wsId = '';
  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.SCANNER_MIN_GAP_MS = '0';
    delete process.env.ANTHROPIC_API_KEY;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => fakeFetch(String(input))));
    const { db, sql, users, workspaces } = await import('@frithly/db');
    await db.execute(sql`truncate users, workspaces, orgs, fetch_cache cascade`);
    const [u] = await db.insert(users).values({ email: 'p@q.test' }).returning();
    const [ws] = await db.insert(workspaces).values({ name: 'P', ownerId: u.id, plan: 'pro', onboardedAt: new Date(),
      profile: { offer: 'x', proofPoint: '', industries: ['Robotics'], sizes: [], countries: ['United States'], keywords: [], titles: ['VP Sales'], hiringRoles: [], competitors: [] } }).returning();
    wsId = ws.id;
  });
  afterAll(async () => { const { client } = await import('@frithly/db'); await client().end(); vi.unstubAllGlobals(); });

  it('adds new Form D raises to the pool once per day, funds left out', async () => {
    const { ingestFormD } = await import('./jobs/pool');
    await ingestFormD(NOW, 1);
    const { db, orgs } = await import('@frithly/db');
    const all = await db.select().from(orgs);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ domain: 'acmerobotics.test', industry: 'Technology', country: 'United States', source: 'sec_form_d', fundingAmount: 3_200_000, status: 'active' });
    const before = urls.length;
    await ingestFormD(NOW, 1);
    expect(urls.length).toBe(before); // that day is done
  });

  it('a workspace draws the fresh raise, with the raise as a signal', async () => {
    const { db: db0, orgs } = await import('@frithly/db');
    await db0.update(orgs).set({ fundedAt: new Date('2026-12-03T12:00:00Z') < new Date(Date.now() - 80 * 86_400_000) ? new Date() : new Date('2026-12-03T12:00:00Z') });
    const { discoverForWorkspace } = await import('./jobs/discover');
    const fit = vi.fn(async () => undefined);
    await discoverForWorkspace(wsId, fit);
    const { db, companies, signals, eq } = await import('@frithly/db');
    const [co] = await db.select().from(companies).where(eq(companies.workspaceId, wsId));
    expect(co).toMatchObject({ domain: 'acmerobotics.test', source: 'pool', tier: 'hot', discoveredVia: expect.stringMatching(/^Raised \$3\.2M \(SEC Form D, \d{4}-\d{2}-\d{2}\)$/) });
    expect(fit).toHaveBeenCalledWith(co.id);
    const [s] = await db.select().from(signals).where(eq(signals.companyId, co.id));
    expect(s).toMatchObject({ subtype: 'FUNDING', verified: true, url: 'https://www.sec.gov/Archives/edgar/data/1999999/000199999926000001/' });
  });

  it('retires sites that keep failing and brings them back when they load', async () => {
    const { db, orgs, eq } = await import('@frithly/db');
    const { poolUpkeep } = await import('./jobs/pool');
    await db.update(orgs).set({ failCount: 3 });
    await poolUpkeep(NOW);
    expect((await db.select().from(orgs))[0]).toMatchObject({ status: 'retired', retiredReason: 'site down' });
    await db.update(orgs).set({ failCount: 0 }).where(eq(orgs.domain, 'acmerobotics.test'));
    await poolUpkeep(NOW);
    expect((await db.select().from(orgs))[0].status).toBe('active');
  });
});
