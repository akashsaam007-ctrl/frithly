/** Run discovery for one workspace now, with fit checks inline. Usage: pnpm --filter @frithly/worker discover-now <workspace-id> */
import { companies, db, eq } from '@frithly/db';
import { checkFit, discoverForWorkspace } from '../jobs/discover';

const wsId = process.argv[2];
if (!wsId) { console.error('Usage: discover-now <workspace-id>'); process.exit(1); }
const queued: string[] = [];
await discoverForWorkspace(wsId, async (id) => { queued.push(id); });
let scans = 0;
for (const id of queued) await checkFit(id, async () => { scans++; });
const rows = await db.select().from(companies).where(eq(companies.workspaceId, wsId));
const fresh = rows.filter((r) => queued.includes(r.id));
for (const r of fresh) console.log(`${(r.fit ?? '-').padEnd(5)} ${r.tier.padEnd(4)} ${r.domain.padEnd(30)} ${(r.fitReasons ?? '').slice(0, 70).padEnd(72)} ← ${(r.discoveredVia ?? '').slice(0, 70)}`);
console.log(`\nadded ${fresh.length}, fit yes ${fresh.filter((r) => r.fit === 'yes').length}, maybe ${fresh.filter((r) => r.fit === 'maybe').length}, no ${fresh.filter((r) => r.fit === 'no').length}; queued for scanning ${scans}`);
process.exit(0);
