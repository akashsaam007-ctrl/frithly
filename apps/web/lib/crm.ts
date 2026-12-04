import 'server-only';
import { encrypt, type CrmProvider } from '@frithly/core';
import { crmLinks, db, eq, workspaces } from '@/lib/db';
import type { WS } from '@/lib/auth';

/** Save a verified CRM. Reconnecting the same account keeps what was already synced, so no note is posted twice. */
export async function saveCrm(ws: WS, provider: CrmProvider, secret: string, account: string) {
  if (ws.crm?.account !== account) await db.delete(crmLinks).where(eq(crmLinks.workspaceId, ws.id));
  await db.update(workspaces).set({ crm: { provider, tokenEnc: encrypt(secret), account, connectedAt: new Date().toISOString() } }).where(eq(workspaces.id, ws.id));
}
