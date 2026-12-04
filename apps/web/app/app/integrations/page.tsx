import { CRMS, type CrmProvider } from '@frithly/core';
import { requireWorkspace } from '@/lib/auth';
import { IntegrationsView } from './view';

export default async function Integrations({ searchParams }: { searchParams: Promise<{ flash?: string; e?: string }> }) {
  const { ws } = await requireWorkspace();
  const sp = await searchParams;
  const c = ws.crm;
  // The token never leaves the server.
  const crm = c ? { provider: c.provider as CrmProvider, account: c.account, connectedAt: c.connectedAt, lastSyncAt: c.lastSyncAt ?? null, lastError: c.lastError ?? null, paused: !!c.paused } : null;
  // Sign-in CRMs work only once their app keys are on the server.
  const ready = Object.fromEntries(Object.entries(CRMS).map(([k, i]) => [k, i.kind === 'token' || !!process.env[i.env!]]));
  const i = ws.integrations ?? {};
  // Secrets stay on the server; the page only learns what's connected.
  const tools = {
    slack: i.slack ? { lastError: i.slack.lastError ?? null } : null,
    zapier: i.zapier ? { lastError: i.zapier.lastError ?? null } : null,
    calendly: i.calendly ? { account: i.calendly.account, lastError: i.calendly.lastError ?? null } : null,
    calcom: i.calcom ? { account: i.calcom.account, lastError: i.calcom.lastError ?? null } : null,
    google: i.google ? { account: i.google.account, lastError: i.google.lastError ?? null, write: !!i.google.write } : null,
    outlook: i.microsoft ? { account: i.microsoft.account, lastError: i.microsoft.lastError ?? null } : null,
    bookingLink: i.bookingLink ?? null,
    googleReady: !!process.env.GOOGLE_CLIENT_ID,
    msReady: !!process.env.MS_CLIENT_ID,
  };
  return <IntegrationsView tools={tools} microsoft={!!process.env.MS_CLIENT_ID} crm={crm} ready={ready} flash={sp.flash?.slice(0, 200)} error={sp.e?.slice(0, 200)} />;
}
