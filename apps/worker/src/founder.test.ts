/** Founder alerts fire once per problem, again only after it was fixed; the digest finds trials and upgrades from real rows. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const DB = process.env.TEST_DATABASE_URL;
if (DB && !/test/.test(DB)) throw new Error('TEST_DATABASE_URL must point at a database with "test" in its name; these tests wipe it.');
const d = DB ? describe : describe.skip;
const slack: string[] = [];

d('founder alerts and digest', () => {
  let ws = '', mb = '';
  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ALERT_SLACK_WEBHOOK = 'https://hooks.slack.test/x';
    delete process.env.HEARTBEAT_URL;
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { slack.push(JSON.parse(init.body).text); return new Response('ok'); }));
    const { db, sql, users, workspaces, members, mailboxes, activity, adminSettings } = await import('@frithly/db');
    await db.execute(sql`truncate users, workspaces cascade`);
    await db.delete(adminSettings);
    const [u] = await db.insert(users).values({ email: 'f@q.test', lastSeenAt: new Date() }).returning();
    const [w] = await db.insert(workspaces).values({ name: 'Trialco', ownerId: u.id, plan: 'trial', trialEndsAt: new Date(Date.now() + 2 * 86_400_000), onboardedAt: new Date() }).returning();
    await db.insert(members).values({ workspaceId: w.id, userId: u.id, role: 'owner' });
    const [m] = await db.insert(mailboxes).values({ workspaceId: w.id, email: 'a@trialco.test', provider: 'smtp', secretEnc: 'x', status: 'paused', lastError: 'Paused automatically: 9 of 60 emails bounced in the last 14 days.' }).returning();
    await db.insert(activity).values([{ workspaceId: w.id, userId: u.id, path: '/app/billing' }, { workspaceId: w.id, userId: u.id, path: '/app' }]);
    ws = w.id; mb = m.id;
  });
  afterAll(async () => { const { client } = await import('@frithly/db'); await client().end(); vi.unstubAllGlobals(); });

  it('alerts once while a mailbox stays paused, and again after it was fixed and broke again', async () => {
    const { founderAlerts } = await import('./jobs/founder');
    const { db, mailboxes, eq } = await import('@frithly/db');
    await founderAlerts();
    expect(slack.filter((t) => t.includes('paused for bounces'))).toHaveLength(1);
    await founderAlerts();
    expect(slack.filter((t) => t.includes('paused for bounces'))).toHaveLength(1);
    await db.update(mailboxes).set({ status: 'active', lastError: null }).where(eq(mailboxes.id, mb));
    await founderAlerts();
    await db.update(mailboxes).set({ status: 'paused', lastError: 'Paused automatically: again' }).where(eq(mailboxes.id, mb));
    await founderAlerts();
    expect(slack.filter((t) => t.includes('paused for bounces'))).toHaveLength(2);
  });

  it('the digest lists a trial that looked at billing as close to buying', async () => {
    const { morningDigest } = await import('./jobs/founder');
    slack.length = 0;
    await morningDigest();
    expect(slack[0]).toMatch(/Trials close to buying \(1\)\n• Trialco, 2d left: Looked at billing 1×/);
  });

  it('records MRR history and builds the Monday report', async () => {
    const { weeklyReport } = await import('./jobs/founder');
    const { db, adminSettings, eq } = await import('@frithly/db');
    slack.length = 0;
    await weeklyReport();
    expect(slack[0]).toMatch(/your week\*\nMRR \$0/);
    const [h] = await db.select().from(adminSettings).where(eq(adminSettings.key, 'mrrHistory'));
    expect(Object.keys(h.value as object)).toHaveLength(1);
    expect(ws).toBeTruthy();
  });
});
