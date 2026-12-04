import { requireWorkspace } from '@/lib/auth';
import { IntegrationsView } from './view';

export default async function Integrations() {
  const { ws } = await requireWorkspace();
  const c = ws.crm;
  // The token never leaves the server.
  const crm = c ? { provider: c.provider, account: c.account, connectedAt: c.connectedAt, lastSyncAt: c.lastSyncAt ?? null, lastError: c.lastError ?? null, paused: !!c.paused } : null;
  return <IntegrationsView microsoft={!!process.env.MS_CLIENT_ID} crm={crm} />;
}
