/** Dev only: a Pro workspace with 60 days of sends, replies and deals, to look at Analytics. Never run against production. */
import { companies, db, deals, enrollments, eq, mailboxes, meetings, members, messages, opportunities, sequences, sessions, signals, sql, tasks, users, workspaces } from '@frithly/db';
import { encrypt, sha256 } from '@frithly/core';
if (!/test/.test(process.env.DATABASE_URL ?? '')) throw new Error('test databases only');
const DAY = 86_400_000;
await db.execute(sql`truncate users, workspaces cascade`);
const [u] = await db.insert(users).values({ email: 'demo@frithly.test', name: 'Demo' }).returning();
const [ws] = await db.insert(workspaces).values({ name: 'Demo Co', ownerId: u.id, plan: (process.env.PLAN ?? 'pro') as never, onboardedAt: new Date(),
  profile: { offer: 'x', proofPoint: '', industries: [], sizes: [], countries: [], keywords: [], titles: [], hiringRoles: [], competitors: [] } }).returning();
await db.insert(members).values({ workspaceId: ws.id, userId: u.id, role: 'owner' });
await db.insert(sessions).values({ id: sha256('demo-token'), userId: u.id, expiresAt: new Date(Date.now() + 9 * DAY) });
const [seq] = await db.insert(sequences).values({ workspaceId: ws.id, name: 'x', steps: [{ channel: 'email', day: 0, brief: '' }], isDefault: true }).returning();
const mbs = await db.insert(mailboxes).values([
  { workspaceId: ws.id, email: 'jo@demo.test', provider: 'smtp', secretEnc: 'x', warmupStartedAt: new Date(Date.now() - 40 * DAY), sentDay: new Date().toISOString().slice(0, 10), sentToday: 23, dns: { spf: true, dkim: true, dmarc: true, at: new Date().toISOString() }, lastPolledAt: new Date(Date.now() - 4 * 60_000) },
  { workspaceId: ws.id, email: 'sam@demo-mail.test', provider: 'smtp', secretEnc: 'x', warmupStartedAt: new Date(Date.now() - 9 * DAY), dns: { spf: true, dkim: true, dmarc: false, at: new Date().toISOString() }, lastPolledAt: new Date(Date.now() - 7 * 60_000) },
]).returning();
const subs = ['FUNDING', 'NEW_LEADER', 'ROLE_MATCH', 'TECH_ADOPTION', 'FIRST_IN_FUNCTION'] as const;
let r = 7;
const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
for (let i = 0; i < 120; i++) {
  const st = subs[i % 5], ago = Math.floor(rnd() * 58) + 1, start = new Date(Date.now() - ago * DAY);
  const [co] = await db.insert(companies).values({ workspaceId: ws.id, domain: `c${i}.test`, name: `Company ${i}` }).returning();
  const [sg] = await db.insert(signals).values({ workspaceId: ws.id, companyId: co.id, type: 'x', label: st, fingerprint: `f${i}`, subtype: st, seenAt: new Date(start.getTime() - (4 + rnd() * 30) * 3_600_000) }).returning();
  const [o] = await db.insert(opportunities).values({ workspaceId: ws.id, companyId: co.id, signalId: sg.id, releasedOn: start.toISOString().slice(0, 10) }).returning();
  if (rnd() < 0.15) continue; // surfaced, not sent
  const mb = mbs[i % 3 === 0 ? 1 : 0];
  const [e] = await db.insert(enrollments).values({ workspaceId: ws.id, opportunityId: o.id, sequenceId: seq.id, mailboxId: mb.id, startedAt: start, unsubToken: `t${i}` }).returning();
  const n = 1 + Math.floor(rnd() * 4);
  const boost = st === 'FUNDING' ? 2.2 : 1;
  for (let k = 0; k < n; k++) {
    const at = new Date(start.getTime() + [0, 3, 10, 20][k] * DAY);
    if (at > new Date()) break;
    await db.insert(messages).values({ workspaceId: ws.id, enrollmentId: e.id, mailboxId: mb.id, direction: 'out', fromAddr: mb.email, toAddr: 'p@x.test', subject: 's', body: 'b', at, fresh: k > 0 && rnd() < 0.4 });
    if (k === 0 && rnd() < 0.03) { await db.insert(messages).values({ workspaceId: ws.id, enrollmentId: e.id, mailboxId: mb.id, direction: 'in', classification: 'bounce', fromAddr: 'x', toAddr: mb.email, subject: 'x', body: 'x', at: new Date(at.getTime() + 3_600_000) }); break; }
    if (rnd() < 0.07 * boost) {
      const cls = rnd() < 0.45 ? 'interested' : rnd() < 0.5 ? 'not_interested' : 'later';
      const rat = new Date(at.getTime() + 20 * 3_600_000);
      await db.insert(messages).values({ workspaceId: ws.id, enrollmentId: e.id, mailboxId: mb.id, direction: 'in', classification: cls, fromAddr: 'p@x.test', toAddr: mb.email, subject: 're', body: 'x', at: rat });
      if (cls === 'interested' && rnd() < 0.6) await db.insert(deals).values({ workspaceId: ws.id, companyId: co.id, opportunityId: o.id, stage: 'Meeting', updatedAt: new Date(rat.getTime() + DAY) });
      break;
    }
  }
}
// Calendar: meetings with some companies (past ones waiting for an outcome, upcoming ones), tasks, scheduled follow-ups.
await db.update(workspaces).set({ sending: { tz: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, signature: 'Demo', postalAddress: 'x', optOutLine: 'x' } as never,
  integrations: { google: { enc: encrypt('x'), account: 'demo@frithly.test', addedAt: new Date().toISOString(), checkedAt: new Date(Date.now() - 3 * 60_000).toISOString(), write: true } } }).where(eq(workspaces.id, ws.id));
const opps = await db.select({ id: opportunities.id }).from(opportunities).where(eq(opportunities.workspaceId, ws.id)).limit(12);
const at = (d: number, h: number, m = 0) => { const x = new Date(); x.setUTCHours(h - 5, m - 30, 0, 0); return new Date(x.getTime() + d * DAY); }; // IST wall clock
const plan: [number, number, number][] = [[-2, 11, 0], [-1, 15, 0], [0, 16, 30], [1, 10, 0], [1, 14, 30], [3, 11, 0], [6, 10, 30]];
for (const [k, [d, h, m]] of plan.entries()) await db.insert(meetings).values({ workspaceId: ws.id, opportunityId: opps[k]!.id, provider: 'google', extId: `ev${k}`, title: 'Intro call', startsAt: at(d, h, m), endsAt: at(d, h, m + 30), joinUrl: 'https://meet.google.com/abc-defg-hij', attendee: `p${k}@x.test` });
for (const [k, d] of [-1, 0, 0, 2, 4].entries()) await db.insert(tasks).values({ workspaceId: ws.id, opportunityId: opps[k + 7]!.id, type: ['call_task', 'linkedin_invite', 'linkedin_message', 'call_task', 'linkedin_invite'][k]!, title: 'Task', dueAt: at(d, 10) });
const ens = await db.select({ id: enrollments.id }).from(enrollments).where(eq(enrollments.workspaceId, ws.id)).limit(8);
for (const [k, e] of ens.entries()) await db.update(enrollments).set({ status: 'active', stepIndex: 1 + (k % 3), nextRunAt: at(k % 5, 9 + k, 15) }).where(eq(enrollments.id, e.id));
console.log('seeded', ws.id);
process.exit(0);
