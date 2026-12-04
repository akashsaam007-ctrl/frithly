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
  return <IntegrationsView microsoft={!!process.env.MS_CLIENT_ID} crm={crm} ready={ready} flash={sp.flash?.slice(0, 200)} error={sp.e?.slice(0, 200)} />;
}
