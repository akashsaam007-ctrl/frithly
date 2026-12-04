import 'server-only';
import { decrypt, encrypt } from '@frithly/core';
import { googleBusy, googleInvite, msAccess, msBusy, msInvite, type Busy, type NewEvent } from '@frithly/engine';
import { db, sql, workspaces, type WorkspaceIntegrations } from '@/lib/db';
import type { WS } from '@/lib/auth';

/** The calendar we read and write for this workspace: Google first, then Outlook. */
export function calendarOf(ws: WS): { kind: 'google' | 'microsoft'; account: string; write: boolean } | null {
  const i: WorkspaceIntegrations = ws.integrations ?? {};
  if (i.google && !i.google.lastError) return { kind: 'google', account: i.google.account, write: !!i.google.write };
  if (i.microsoft && !i.microsoft.lastError) return { kind: 'microsoft', account: i.microsoft.account, write: true };
  return null;
}

/** Microsoft rotates refresh tokens; keep the new one (merged, so other settings changed meanwhile stay). */
async function ms(ws: WS) {
  const t = await msAccess(decrypt(ws.integrations!.microsoft!.enc));
  if (t.refresh) await db.update(workspaces).set({ integrations: sql`jsonb_set(${workspaces.integrations}, '{microsoft,enc}', ${JSON.stringify(encrypt(t.refresh))}::jsonb)` }).where(sql`${workspaces.id} = ${ws.id}`);
  return t.access;
}

/** Busy blocks, read live and never stored. Gives up after `ms` so a slow calendar can't hold a page. */
export async function busyBlocks(ws: WS, from: Date, to: Date, ms_ = 5000): Promise<Busy[] | null> {
  const c = calendarOf(ws);
  if (!c) return null;
  const read = c.kind === 'google' ? googleBusy(decrypt(ws.integrations!.google!.enc), from, to) : ms(ws).then((a) => msBusy(a, from, to));
  return Promise.race([read, new Promise<null>((r) => setTimeout(() => r(null), ms_))]).catch(() => null);
}

export async function sendInviteVia(ws: WS, ev: NewEvent) {
  const c = calendarOf(ws);
  if (!c?.write) return null;
  return c.kind === 'google' ? { kind: c.kind, m: await googleInvite(decrypt(ws.integrations!.google!.enc), ev) } : { kind: c.kind, m: await msInvite(await ms(ws), c.account, ev) };
}
