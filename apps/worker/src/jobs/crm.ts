/**
 * Every few minutes: push engaged companies (replied, meeting, won, lost) into the workspace's CRM.
 * Company, person and deal are created once (crm_links remembers them); after that only the deal stage
 * moves and new emails in the thread are added as notes. Nothing in the CRM is deleted.
 */
import { and, companies, contacts, crmLinks, db, enrollments, eq, inArray, isNotNull, messages, opportunities, workspaces } from '@frithly/db';
import { decrypt } from '@frithly/core';
import { CrmError, crmClient, type Crm, type DealStage } from '@frithly/engine';
import { log } from '../lib';

const ENGAGED: DealStage[] = ['replied', 'meeting', 'won', 'lost'];
const PER_RUN = 50;

export async function syncCrmAll(client: (provider: 'hubspot' | 'pipedrive', token: string) => Crm = crmClient) {
  const wss = await db.select().from(workspaces).where(isNotNull(workspaces.crm));
  for (const ws of wss) if (ws.crm && !ws.crm.paused) await syncWorkspace(ws, client(ws.crm.provider, decrypt(ws.crm.tokenEnc)));
}

export async function syncWorkspace(ws: typeof workspaces.$inferSelect, crm: Crm) {
  const links = await db.select().from(crmLinks).where(eq(crmLinks.workspaceId, ws.id));
  const remote = (kind: string, localId: string) => links.find((l) => l.kind === kind && l.localId === localId);
  const remember = async (kind: 'company' | 'person' | 'deal' | 'message', localId: string, remoteId: string, state?: string) => {
    await db.insert(crmLinks).values({ workspaceId: ws.id, kind, localId, remoteId, state })
      .onConflictDoUpdate({ target: [crmLinks.workspaceId, crmLinks.kind, crmLinks.localId], set: { remoteId, state } });
    links.push({ id: '', workspaceId: ws.id, kind, localId, remoteId, state: state ?? null, createdAt: new Date() });
  };

  const rows = await db.select({ o: opportunities, c: companies, ct: contacts })
    .from(opportunities).innerJoin(companies, eq(companies.id, opportunities.companyId)).leftJoin(contacts, eq(contacts.id, opportunities.contactId))
    .where(and(eq(opportunities.workspaceId, ws.id), inArray(opportunities.status, ENGAGED)));
  let synced = 0, lastError: string | undefined;

  for (const { o, c, ct } of rows) {
    if (synced >= PER_RUN) break;
    const thread = await db.select({ m: messages }).from(messages).innerJoin(enrollments, eq(enrollments.id, messages.enrollmentId))
      .where(eq(enrollments.opportunityId, o.id)).orderBy(messages.at);
    const newMail = thread.filter(({ m }) => !remote('message', m.id) && m.fromAddr !== '[erased]' && m.toAddr !== '[erased]');
    const deal = remote('deal', o.id);
    if (deal?.state === o.status && !newMail.length) continue;
    try {
      const companyId = remote('company', c.id)?.remoteId ?? await crm.company({ domain: c.domain, name: c.name });
      if (!remote('company', c.id)) await remember('company', c.id, companyId);
      let personId: string | null = null;
      if (ct?.email) {
        personId = remote('person', ct.id)?.remoteId ?? await crm.person({ email: ct.email, name: ct.name, title: ct.role }, companyId);
        if (!remote('person', ct.id)) await remember('person', ct.id, personId);
      }
      let dealId = deal?.remoteId ?? null;
      if (deal?.state !== o.status) {
        dealId = await crm.deal({ title: `${c.name} (Frithly)`, stage: o.status as DealStage, companyId, personId, existingId: dealId });
        await remember('deal', o.id, dealId, o.status);
      }
      for (const { m } of newMail) {
        const text = `${m.direction === 'out' ? 'Sent from Frithly' : 'Reply'}: ${m.subject}\n\n${m.body.slice(0, 4000)}`;
        await remember('message', m.id, await crm.note({ text, at: m.at, companyId, personId, dealId }));
      }
      synced++;
    } catch (e) {
      lastError = (e as Error).message.slice(0, 300);
      // A refused token won't fix itself: pause and show the user, instead of failing every few minutes.
      if (e instanceof CrmError && e.auth) {
        await db.update(workspaces).set({ crm: { ...ws.crm!, paused: true, lastError: 'Your CRM refused the access token. Reconnect it on the Integrations page.' } }).where(eq(workspaces.id, ws.id));
        log('crm', 'token refused, paused', { workspace: ws.id });
        return;
      }
      log('crm', 'sync failed', { workspace: ws.id, company: c.domain, error: lastError });
    }
  }
  if (synced || lastError || ws.crm?.lastError) {
    await db.update(workspaces).set({ crm: { ...ws.crm!, lastSyncAt: new Date().toISOString(), lastError } }).where(eq(workspaces.id, ws.id));
  }
}
