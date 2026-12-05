import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as s from './schema';

/**
 * Count one use of `key` in a fixed window and say whether it is within `max`. Atomic (one upsert), so parallel
 * requests can't slip past. The count goes up even when refused, which keeps a hammering client refused.
 */
export async function hitLimit(db: PgDatabase<PgQueryResultHKT, typeof s>, key: string, max: number, windowSec: number) {
  const rows = (await db.execute(sql`
    insert into rate_limits (key, window_start, count) values (${key}, now(), 1)
    on conflict (key) do update set
      count = case when rate_limits.window_start < now() - make_interval(secs => ${windowSec}) then 1 else rate_limits.count + 1 end,
      window_start = case when rate_limits.window_start < now() - make_interval(secs => ${windowSec}) then now() else rate_limits.window_start end
    returning count`)) as unknown as { count: number }[];
  const n = Number(rows[0]?.count ?? 1);
  return { ok: n <= max, count: n };
}

/** Daily AI-call ceilings. Change them in admin → Settings (stored as admin_settings 'aiCaps'). */
export const DEFAULT_AI_CAPS = { perWorkspace: 2000, total: 50000 };
export class AiCapReached extends Error {}

/**
 * The AI meter apps register with the engine: counts each call per workspace and in total per UTC day, and throws
 * AiCapReached past a cap, so a runaway loop or an abusive account can't drain the Anthropic balance. The first call
 * over a cap each day is logged as a security event (the founder alerts pick it up).
 */
export function makeAiMeter(db: PgDatabase<PgQueryResultHKT, typeof s>) {
  let caps = { ...DEFAULT_AI_CAPS, at: 0 };
  return async (ws?: string) => {
    if (Date.now() - caps.at > 60_000) {
      const rows = (await db.execute(sql`select value from admin_settings where key = 'aiCaps'`)) as unknown as { value: Partial<typeof DEFAULT_AI_CAPS> }[];
      caps = { ...DEFAULT_AI_CAPS, ...(rows[0]?.value ?? {}), at: Date.now() };
    }
    const day = new Date().toISOString().slice(0, 10);
    const total = await hitLimit(db, `ai:all:${day}`, caps.total, 86_400);
    const mine = ws ? await hitLimit(db, `ai:ws:${ws}:${day}`, caps.perWorkspace, 86_400) : { ok: true, count: 0 };
    if (total.ok && mine.ok) return;
    const which = !total.ok ? 'total' : 'workspace';
    if (total.count === caps.total + 1 || mine.count === caps.perWorkspace + 1) {
      await db.insert(s.securityEvents).values({ kind: 'ai.cap', workspaceId: !total.ok ? null : ws ?? null, detail: { which, caps: { perWorkspace: caps.perWorkspace, total: caps.total } } });
    }
    throw new AiCapReached(`Daily AI limit reached (${which}). It resets at midnight UTC; raise it in admin → Settings.`);
  };
}
