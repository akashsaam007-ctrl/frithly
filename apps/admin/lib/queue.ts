import 'server-only';
import { PgBoss } from 'pg-boss';

/** The worker's queues (pg-boss, in Postgres). The admin only sends, retries and deletes; it never runs jobs. */
const g = globalThis as unknown as { __boss?: Promise<PgBoss> };
export function boss() {
  g.__boss ??= (async () => {
    const b = new PgBoss({ connectionString: process.env.DATABASE_URL!, schema: 'pgboss', supervise: false, schedule: false, migrate: false });
    await b.start();
    return b;
  })();
  return g.__boss;
}

/** Send a job, creating its queue first if the worker hasn't yet (a new queue, or the worker not redeployed). */
export async function send(name: string, data: object, opts: Parameters<PgBoss['send']>[2] = {}) {
  const b = await boss();
  if (!(await b.getQueue(name))) await b.createQueue(name).catch(() => undefined);
  return b.send(name, data, opts);
}
