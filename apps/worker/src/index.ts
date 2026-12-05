import { PgBoss } from 'pg-boss';
import { applySecrets } from '@frithly/core';
import { appSecrets, companies, db, eq, makeAiMeter, opportunities } from '@frithly/db';
import { aiScope, setAiMeter } from '@frithly/engine';
import { dueCompanies, scanCompany } from './jobs/scan';
import { enrichOpportunity, findContactEmail, findContactPhone, lookupCompany, releaseAll } from './jobs/release';
import { syncCrmAll } from './jobs/crm';
import { calendarPush, integrationsAll } from './jobs/integrations';
import { autoApprove, enrollApproved, runDue } from './jobs/send';
import { pollAll } from './jobs/poll';
import { checkFit, discoverAll, discoverForWorkspace } from './jobs/discover';
import { learnAll, learnWorkspace } from './jobs/learn';
import { poolDaily } from './jobs/pool';
import { adminSetting, log, pruneUnengaged, type SendingSwitch } from './lib';
import { costSnapshot, founderAlerts, founderMail, morningDigest, notify, purgeActivity, weeklyReport } from './jobs/founder';

// Keys set in admin → Keys win over this server's .env; refreshed every minute.
const loadKeys = async () => {
  try { applySecrets(await db.select({ name: appSecrets.name, valueEnc: appSecrets.valueEnc }).from(appSecrets)); }
  catch (e) { console.error('[keys] could not load keys:', (e as Error).message); }
};
await loadKeys();
setInterval(loadKeys, 60_000).unref();

// Daily AI caps, per workspace and in total (admin → Settings). A job over a cap fails instead of spending.
setAiMeter(makeAiMeter(db));
/** Run a job with its workspace known to the AI meter. */
const asWs = async <T>(kind: 'opp' | 'company', id: string, fn: () => Promise<T>) => {
  const [r] = kind === 'opp'
    ? await db.select({ ws: opportunities.workspaceId }).from(opportunities).where(eq(opportunities.id, id))
    : await db.select({ ws: companies.workspaceId }).from(companies).where(eq(companies.id, id));
  return aiScope.run({ ws: r?.ws }, fn);
};

/**
 * Background worker. Runs on the VPS (outbound port 25 only when EMAIL_FINDER=smtp).
 * Queues live in Postgres (pg-boss), so there is no Redis to run.
 */
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const boss = new PgBoss({ connectionString: url, schema: 'pgboss' });
boss.on('error', (e) => log('boss', 'error', { error: String(e) }));
await boss.start();

const Q = {
  scanTick: 'scan-tick',
  scanCompany: 'scan-company',
  releaseTick: 'release-tick',
  enrich: 'enrich-opportunity',
  sendTick: 'send-tick',
  pollTick: 'poll-tick',
  findEmail: 'find-email',
  findPhone: 'find-phone',
  lookup: 'lookup-company',
  discoverTick: 'discover-tick',
  discover: 'discover-workspace',
  fit: 'fit-check',
  learn: 'learn-tick',
  learnWorkspace: 'learn-workspace',
  crm: 'crm-tick',
  integrations: 'integrations-tick',
  pool: 'pool-tick',
  calendarSync: 'calendar-sync',
  founderAlerts: 'founder-alerts',
  founderDigest: 'founder-digest',
  founderWeekly: 'founder-weekly',
  founderCosts: 'founder-costs',
  founderMail: 'founder-mail',
  founderTest: 'founder-test',
} as const;

for (const q of Object.values(Q)) await boss.createQueue(q).catch(() => undefined);

const one = <T>(fn: (data: T) => Promise<unknown>) => async (jobs: { data: T }[]) => {
  for (const j of jobs) await fn(j.data);
};

await boss.work(Q.scanTick, one(async () => {
  for (const c of await dueCompanies(Number(process.env.SCAN_BATCH ?? 60))) {
    await boss.send(Q.scanCompany, { companyId: c.id }, { singletonKey: c.id, retryLimit: 1 });
  }
}));
await boss.work<{ companyId: string }>(Q.scanCompany, { batchSize: 1, localConcurrency: Number(process.env.SCAN_CONCURRENCY ?? 4) }, one((d: { companyId: string }) => asWs('company', d.companyId, () => scanCompany(d.companyId))));
await boss.work(Q.releaseTick, one(() => releaseAll((oppId) => boss.send(Q.enrich, { oppId }, { singletonKey: oppId, retryLimit: 2, retryDelay: 300 }))));
await boss.work<{ oppId: string }>(Q.enrich, { batchSize: 1, localConcurrency: Number(process.env.ENRICH_CONCURRENCY ?? 3) }, one((d: { oppId: string }) => asWs('opp', d.oppId, () => enrichOpportunity(d.oppId))));
/** SENDING_DISABLED=1: scan, score and draft, but never send. For test machines and hosts that forbid outbound email. */
const sendingOff = process.env.SENDING_DISABLED === '1';
if (sendingOff) log('worker', 'sending disabled: nothing will be emailed', {});
await boss.work(Q.sendTick, one(async () => {
  if (sendingOff) return;
  // The admin app's circuit breaker: everything, or one provider (google | microsoft | smtp).
  const sw = await adminSetting<SendingSwitch>('sending', {});
  if (sw.all) return;
  await autoApprove(); await enrollApproved(); await runDue(sw.providers ?? []);
}));
await boss.work(Q.pollTick, one(() => pollAll()));
await boss.work<{ contactId: string; makeMain?: boolean; hold?: string }>(Q.findEmail, { batchSize: 1, localConcurrency: 2 }, one((d: { contactId: string; makeMain?: boolean; hold?: string }) => findContactEmail(d.contactId, d.makeMain, d.hold)));
await boss.work<{ contactId: string; hold?: string }>(Q.findPhone, { batchSize: 1, localConcurrency: 2 }, one((d: { contactId: string; hold?: string }) => findContactPhone(d.contactId, d.hold)));
await boss.work<{ companyId: string; hold?: string }>(Q.lookup, { batchSize: 1, localConcurrency: 2 }, one((d: { companyId: string; hold?: string }) => lookupCompany(d.companyId, scanCompany, d.hold)));

/* The self-filling list: daily discovery per workspace, then a fit check per new company. */
await boss.work(Q.discoverTick, one(() => discoverAll((wsId) => boss.send(Q.discover, { wsId }, { singletonKey: wsId, retryLimit: 1 }))));
await boss.work<{ wsId: string }>(Q.discover, { batchSize: 1, localConcurrency: 1 }, one((d: { wsId: string }) => aiScope.run({ ws: d.wsId }, () => discoverForWorkspace(d.wsId, (companyId) => boss.send(Q.fit, { companyId }, { singletonKey: companyId, retryLimit: 1 })))));
await boss.work<{ companyId: string }>(Q.fit, { batchSize: 1, localConcurrency: 2 }, one((d: { companyId: string }) => asWs('company', d.companyId, () => checkFit(d.companyId, (companyId) => boss.send(Q.scanCompany, { companyId }, { singletonKey: companyId, retryLimit: 1 })))));

await boss.work(Q.crm, one(() => syncCrmAll()));
await boss.work(Q.integrations, one(() => integrationsAll()));
// A calendar pushed a change: read that workspace's calendars now (singleton per workspace collapses bursts).
await boss.work<{ wsId: string }>(Q.calendarSync, { batchSize: 1, localConcurrency: 2 }, one((d: { wsId: string }) => calendarPush(d.wsId)));
await boss.work(Q.learn, one(async () => { await learnAll(); await pruneUnengaged(); }));
await boss.schedule(Q.learn, '10 1 * * *'); // learn first, so tonight's discovery uses it
await boss.work<{ wsId: string }>(Q.learnWorkspace, one((d) => learnWorkspace(d.wsId))); // "Re-tune now" from the admin app
await boss.work(Q.pool, one(() => poolDaily()));
await boss.schedule(Q.pool, '20 1 * * *'); // new Form D raises in the pool before tonight's discovery
await boss.schedule(Q.discoverTick, '40 1 * * *');
await boss.schedule(Q.scanTick, '*/20 * * * *');
await boss.schedule(Q.releaseTick, '5 * * * *');
await boss.schedule(Q.sendTick, '* * * * *');
await boss.schedule(Q.pollTick, '*/5 * * * *');
await boss.schedule(Q.crm, '*/5 * * * *');
await boss.schedule(Q.integrations, '*/5 * * * *');

// The founder's side: alerts, digest, report, real costs, and emails sent from the admin app.
await boss.work(Q.founderAlerts, one(() => founderAlerts()));
await boss.work(Q.founderDigest, one(async () => { await morningDigest(); await purgeActivity(); }));
await boss.work(Q.founderWeekly, one(() => weeklyReport()));
await boss.work(Q.founderCosts, one(() => costSnapshot()));
await boss.work<{ to: string; subject: string; text: string; replyTo?: string }>(Q.founderMail, one((d) => founderMail(d)));
await boss.work(Q.founderTest, one(() => notify('test alert', 'Alerts reach you here. Nothing is wrong.')));
await boss.schedule(Q.founderAlerts, '*/5 * * * *');
await boss.schedule(Q.founderDigest, '30 8 * * *', null, { tz: 'Asia/Kolkata' });
await boss.schedule(Q.founderWeekly, '45 8 * * 1', null, { tz: 'Asia/Kolkata' });
await boss.schedule(Q.founderCosts, '15 */6 * * *');

/** Web app can ask for an immediate scan or enrichment via these queues too. */
log('worker', 'started', { queues: Object.values(Q) });

const stop = async () => { await boss.stop({ graceful: true, timeout: 20_000 }); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
