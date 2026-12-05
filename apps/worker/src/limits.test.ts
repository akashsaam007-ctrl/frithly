/** Rate limits count atomically per window; the AI meter stops a workspace at its daily cap and logs it once. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DB = process.env.TEST_DATABASE_URL;
if (DB && !/test/.test(DB)) throw new Error('TEST_DATABASE_URL must point at a database with "test" in its name; these tests wipe it.');
const d = DB ? describe : describe.skip;

d('limits', () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    const { db, rateLimits, securityEvents, adminSettings } = await import('@frithly/db');
    await db.delete(rateLimits); await db.delete(securityEvents); await db.delete(adminSettings);
  });
  afterAll(async () => { const { client } = await import('@frithly/db'); await client().end(); });

  it('counts parallel hits exactly and refuses past the max', async () => {
    const { db, hitLimit } = await import('@frithly/db');
    const r = await Promise.all(Array.from({ length: 12 }, () => hitLimit(db, 'test:par', 10, 60)));
    expect(r.filter((x) => x.ok)).toHaveLength(10);
    expect(Math.max(...r.map((x) => x.count))).toBe(12);
  });

  it('the AI meter stops one workspace at its cap, others keep going, and logs once', async () => {
    const { db, adminSettings, securityEvents, makeAiMeter, AiCapReached, eq } = await import('@frithly/db');
    await db.insert(adminSettings).values({ key: 'aiCaps', value: { perWorkspace: 2, total: 100 } });
    const meter = makeAiMeter(db);
    const ws = '00000000-0000-0000-0000-00000000000a';
    await meter(ws); await meter(ws);
    await expect(meter(ws)).rejects.toBeInstanceOf(AiCapReached);
    await expect(meter(ws)).rejects.toBeInstanceOf(AiCapReached);
    await meter('00000000-0000-0000-0000-00000000000b');
    const ev = await db.select().from(securityEvents).where(eq(securityEvents.kind, 'ai.cap'));
    expect(ev).toHaveLength(1);
    expect(ev[0].workspaceId).toBe(ws);
  });
});
