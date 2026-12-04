/** Lookups are charged only for a result: 1 per verified email, 10 per phone, phones shared inside a workspace. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const DB = process.env.TEST_DATABASE_URL;
if (DB && !/test/.test(DB)) throw new Error('TEST_DATABASE_URL must point at a database with "test" in its name; these tests wipe it.');
const d = DB ? describe : describe.skip;

let emailResult = { email: 'ann@acme.test', status: 'valid', confidence: 'high', source: 'leadmagic' };
vi.mock('./email', async (orig) => ({ ...(await orig<object>()), findEmailFor: async () => emailResult }));
let mobile: string | null = '+1 (415) 555-0100';
const calls: string[] = [];

d('lookups', () => {
  let ws = '', co = '';
  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.LEADMAGIC_API_KEY = 'k';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); return Response.json({ mobile_number: mobile, message: mobile ? 'Mobile number found.' : 'No mobile found.' }); }));
    const { db, sql, users, workspaces, companies } = await import('@frithly/db');
    await db.execute(sql`truncate users, workspaces cascade`);
    const [u] = await db.insert(users).values({ email: 'l@q.test' }).returning();
    const [w] = await db.insert(workspaces).values({ name: 'L', ownerId: u.id, plan: 'pro' }).returning();
    const [c] = await db.insert(companies).values({ workspaceId: w.id, domain: 'acme.test', name: 'Acme' }).returning();
    ws = w.id; co = c.id;
  });
  afterAll(async () => { const { client } = await import('@frithly/db'); await client().end(); vi.unstubAllGlobals(); });
  const hold = async (n: number) => { const { db, credits } = await import('@frithly/db'); const [h] = await db.insert(credits).values({ workspaceId: ws, delta: -n, reason: 'Looking up: test' }).returning(); return h.id; };
  const spent = async () => { const { db, credits, eq } = await import('@frithly/db'); return (await db.select().from(credits).where(eq(credits.workspaceId, ws))).reduce((a, r) => a + r.delta, 0); };

  it('a verified email costs 1; nothing found costs nothing', async () => {
    const { db, contacts } = await import('@frithly/db');
    const { findContactEmail } = await import('./jobs/release');
    const [a] = await db.insert(contacts).values({ workspaceId: ws, companyId: co, name: 'Ann Lee' }).returning();
    await findContactEmail(a.id, false, await hold(1));
    expect(await spent()).toBe(-1);
    emailResult = { email: null as never, status: 'none', confidence: null as never, source: null as never };
    const [b] = await db.insert(contacts).values({ workspaceId: ws, companyId: co, name: 'Bo Kim' }).returning();
    await findContactEmail(b.id, false, await hold(1));
    expect(await spent()).toBe(-1); // the hold was removed
  });

  it('a phone costs 10 when found, is free for the same person again, and costs nothing when not found', async () => {
    const { db, contacts, companies, eq } = await import('@frithly/db');
    const { findContactPhone } = await import('./jobs/release');
    const [a] = await db.select().from(contacts).where(eq(contacts.name, 'Ann Lee'));
    await findContactPhone(a.id, await hold(10));
    expect((await db.select().from(contacts).where(eq(contacts.id, a.id)))[0]).toMatchObject({ phone: '+1 4155550100', phoneSource: 'leadmagic' });
    expect(await spent()).toBe(-11);
    // The same person under another company row in this workspace: copied, no new search, no charge.
    const [c2] = await db.insert(companies).values({ workspaceId: ws, domain: 'acme2.test', name: 'Acme Labs' }).returning();
    const [dup] = await db.insert(contacts).values({ workspaceId: ws, companyId: c2.id, name: 'Ann Lee', email: 'ann@acme.test', emailStatus: 'valid' }).returning();
    const before = calls.length;
    await findContactPhone(dup.id, await hold(10));
    expect(calls.length).toBe(before);
    expect((await db.select().from(contacts).where(eq(contacts.id, dup.id)))[0].phone).toBe('+1 4155550100');
    expect(await spent()).toBe(-11);
    // Not found: marked checked, nothing charged.
    mobile = null;
    const [c] = await db.insert(contacts).values({ workspaceId: ws, companyId: co, name: 'Cy Day', email: 'cy@acme.test', emailStatus: 'valid' }).returning();
    await findContactPhone(c.id, await hold(10));
    const row = (await db.select().from(contacts).where(eq(contacts.id, c.id)))[0];
    expect(row.phone).toBeNull();
    expect(row.phoneCheckedAt).toBeTruthy();
    expect(await spent()).toBe(-11);
    // A number with no country code and nothing to read it by is not kept or charged.
    mobile = '4155550100';
    const { db: db2, companies: cos } = await import('@frithly/db');
    const [c3] = await db2.insert(cos).values({ workspaceId: ws, domain: 'nowhere.test', name: 'Nowhere' }).returning();
    const [x] = await db.insert(contacts).values({ workspaceId: ws, companyId: c3.id, name: 'Xi Yu', email: 'xi@nowhere.test', emailStatus: 'valid' }).returning();
    await findContactPhone(x.id, await hold(10));
    expect((await db.select().from(contacts).where(eq(contacts.id, x.id)))[0].phone).toBeNull();
    expect(await spent()).toBe(-11);
    // ...but with the company's country it is.
    await db2.update(cos).set({ country: 'United States' }).where(eq(cos.id, c3.id));
    await db.update(contacts).set({ phoneCheckedAt: null }).where(eq(contacts.id, x.id));
    await findContactPhone(x.id, await hold(10));
    expect((await db.select().from(contacts).where(eq(contacts.id, x.id)))[0].phone).toBe('+1 4155550100');
    expect(await spent()).toBe(-21);
  });
});
