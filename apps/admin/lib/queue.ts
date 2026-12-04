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
