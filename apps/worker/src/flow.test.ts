/**
 * End-to-end test of approve → send → LinkedIn task → reply handling, against a real Postgres
 * (TEST_DATABASE_URL) and a local SMTP server. Skipped when no test database is configured.
 */
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const DB = process.env.TEST_DATABASE_URL;
if (DB && !/test/.test(DB)) throw new Error('TEST_DATABASE_URL must point at a database with "test" in its name; these tests wipe it.');
const d = DB ? describe : describe.skip;

d('outreach flow', () => {
  const received: { to: string; raw: string }[] = [];
  let srv: SMTPServer;
  let port = 0;
  let ids: Record<string, string> = {};

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 3).toString('base64');
    srv = new SMTPServer({
      authOptional: true, secure: false, disabledCommands: ['STARTTLS'],
      onAuth: (_a, _s, cb) => cb(null, { user: 'x' }),
      onData: (stream, session, cb) => {
        let raw = '';
        stream.on('data', (c) => (raw += c));
        stream.on('end', () => { received.push({ to: session.envelope.rcptTo[0].address, raw }); cb(); });
      },
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    port = (srv.server.address() as { port: number }).port;

    const { db, users, workspaces, companies, contacts, signals, opportunities, drafts, mailboxes, sql } = await import('@frithly/db');
    const { encrypt } = await import('@frithly/core');
    await db.execute(sql`truncate users, workspaces, suppressions cascade`);
    const [u] = await db.insert(users).values({ email: 'akash@brightline.test', name: 'Akash' }).returning();
    const [ws] = await db.insert(workspaces).values({
      name: 'Brightline', ownerId: u.id, plan: 'starter', onboardedAt: new Date(),
      profile: { offer: 'outbound lists', proofPoint: 'Northwind booked 12 meetings', industries: [], sizes: [], countries: [], keywords: [], titles: ['VP Sales'], hiringRoles: [] },
      sending: { signature: 'Akash\nBrightline', postalAddress: '14 MG Road, Bengaluru', optOutLine: 'Reply "no" and I will not email again.', tz: 'UTC', days: [1, 2, 3, 4, 5, 6, 7], startHour: 0, endHour: 24 },
    }).returning();
    const [co] = await db.insert(companies).values({ workspaceId: ws.id, domain: 'acme.test', name: 'Acme' }).returning();
    const [ct] = await db.insert(contacts).values({ workspaceId: ws.id, companyId: co.id, name: 'Priya Raman', role: 'VP Sales', email: 'priya@acme.test', emailStatus: 'valid' }).returning();
    const [sg] = await db.insert(signals).values({ workspaceId: ws.id, companyId: co.id, type: 'hiring', label: 'Hiring 3 SDRs', fingerprint: 'h1' }).returning();
    const [op] = await db.insert(opportunities).values({ workspaceId: ws.id, companyId: co.id, contactId: ct.id, signalId: sg.id, status: 'approved', score: 80 }).returning();
    await db.insert(drafts).values({ opportunityId: op.id, stepIndex: 0, subject: 'your three sdr roles', body: 'Hi Priya,\nSaw Acme is hiring three SDRs.\nWorth a look?', approvedAt: new Date() });
    await db.insert(mailboxes).values({
      workspaceId: ws.id, email: 'akash@brightline.test', fromName: 'Akash', provider: 'smtp', secretEnc: encrypt('pw'),
      config: { smtpHost: '127.0.0.1', smtpPort: port, smtpSecure: false, imapHost: '127.0.0.1', imapPort: 1, imapSecure: false, user: 'akash' },
    });
    ids = { ws: ws.id, op: op.id };
  });

  afterAll(async () => {
    srv.close();
    const { client } = await import('@frithly/db');
    await client().end();
  });

  it('sends the approved first email with footer and unsubscribe headers', async () => {
    const { enrollApproved, runDue } = await import('./jobs/send');
    await enrollApproved();
    await runDue();
    expect(received).toHaveLength(1);
    const p = await simpleParser(received[0].raw);
    expect(p.subject).toBe('your three sdr roles');
    expect(p.text).toContain('14 MG Road, Bengaluru');
    expect(p.text).toContain('Reply "no"');
    expect(received[0].raw).toMatch(/List-Unsubscribe:\s+<http[^>]+\/u\/[^>]+\/one-click>/);
    expect(received[0].raw).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  });

  it('creates a LinkedIn task for the next step', async () => {
    const { db, enrollments, tasks, eq } = await import('@frithly/db');
    await db.update(enrollments).set({ nextRunAt: new Date(Date.now() - 1000) }).where(eq(enrollments.opportunityId, ids.op));
    const { runDue } = await import('./jobs/send');
    await runDue();
    const t = await db.select().from(tasks).where(eq(tasks.workspaceId, ids.ws));
    expect(t.map((x) => x.type)).toEqual(['linkedin_invite']);
  });

  it('a "no" reply stops the sequence and adds to do-not-contact', async () => {
    const { db, enrollments, messages, mailboxes, opportunities, suppressions, eq } = await import('@frithly/db');
    const [out] = await db.select().from(messages).where(eq(messages.direction, 'out'));
    const [mb] = await db.select().from(mailboxes);
    const { handleIncoming } = await import('./jobs/poll');
    await handleIncoming(mb, [{ messageId: '<r1@acme.test>', inReplyTo: out.messageId, references: [], from: 'Priya@acme.test', to: mb.email, subject: 'Re: your three sdr roles', text: 'No\n\nOn Mon, Akash wrote:\n> hi', at: new Date() }]);
    const [e] = await db.select().from(enrollments).where(eq(enrollments.opportunityId, ids.op));
    expect(e.status).toBe('stopped');
    const [op] = await db.select().from(opportunities).where(eq(opportunities.id, ids.op));
    expect(op.status).toBe('lost');
    const s = await db.select().from(suppressions);
    expect(s.map((x) => [x.email, x.workspaceId === null])).toEqual([['priya@acme.test', false]]);
    const { isSuppressed } = await import('./lib');
    expect(await isSuppressed(ids.ws, 'PRIYA@acme.test')).toBe(true);
  });

  it('an opt-out goes on the global list', async () => {
    const { suppress, isSuppressed } = await import('./lib');
    await suppress(ids.ws, 'ravi@other.test', 'optout', true);
    expect(await isSuppressed('00000000-0000-0000-0000-000000000000', 'ravi@other.test')).toBe(true);
  });

  it('autopilot approves only what a person would: Pro plan, every check passing, high-confidence email', async () => {
    const { db, users, workspaces, companies, contacts, signals, opportunities, drafts, eq } = await import('@frithly/db');
    const { checkEmail } = await import('@frithly/core');
    const sending = { signature: 'Akash\nBrightline', postalAddress: '14 MG Road, Bengaluru', optOutLine: 'Reply "no" and I will not email again.', tz: 'UTC', days: [1, 2, 3, 4, 5, 6, 7], startHour: 0, endHour: 24 };
    const subject = 'your three sdr roles';
    const body = 'Hi Lena,\nSaw Northwind is hiring three SDRs this month.\nTeams adding reps that fast usually run out of good accounts by week three.\nIs list building already covered?';
    const make = async (plan: 'pro' | 'starter', approval: 'auto' | 'every', confidence: 'high' | 'medium') => {
      const [u] = await db.insert(users).values({ email: `${plan}-${approval}-${confidence}@t.test` }).returning();
      const [ws] = await db.insert(workspaces).values({ name: 'W', ownerId: u.id, plan, sending, prefs: { approval } }).returning();
      const [co] = await db.insert(companies).values({ workspaceId: ws.id, domain: 'northwind.test', name: 'Northwind' }).returning();
      const [ct] = await db.insert(contacts).values({ workspaceId: ws.id, companyId: co.id, name: 'Lena Fox', role: 'Head of Sales', email: 'lena@northwind.test', emailStatus: 'valid', emailConfidence: confidence }).returning();
      const [sg] = await db.insert(signals).values({ workspaceId: ws.id, companyId: co.id, type: 'hiring', label: 'Hiring 3 SDRs', fingerprint: `a-${ws.id}` }).returning();
      const [op] = await db.insert(opportunities).values({ workspaceId: ws.id, companyId: co.id, contactId: ct.id, signalId: sg.id, status: 'new', releasedOn: '2026-12-04' }).returning();
      await db.insert(drafts).values({ opportunityId: op.id, stepIndex: 0, subject, body });
      return op.id;
    };
    // The draft itself must pass all ten checks, or the test proves nothing.
    expect(checkEmail({ companyName: 'Northwind', domain: 'northwind.test', contactRole: 'Head of Sales', signalLabel: 'Hiring 3 SDRs', emailStatus: 'valid', emailConfidence: 'high', ...sending, subject, body }).filter((c) => !c.pass).map((c) => c.label)).toEqual([]);
    const auto = await make('pro', 'auto', 'high');
    const unsure = await make('pro', 'auto', 'medium');
    const starter = await make('starter', 'auto', 'high');
    const manual = await make('pro', 'every', 'high');
    const { autoApprove } = await import('./jobs/send');
    await autoApprove();
    const status = async (id: string) => (await db.select().from(opportunities).where(eq(opportunities.id, id)))[0].status;
    expect(await status(auto)).toBe('approved');
    expect(await status(unsure)).toBe('new');
    expect(await status(starter)).toBe('new');
    expect(await status(manual)).toBe('new');
  });

  it('pauses a mailbox when bounces go over 5% of the last week', async () => {
    const { db, users, workspaces, mailboxes, messages, enrollments, opportunities, companies, sequences, eq } = await import('@frithly/db');
    const { encrypt } = await import('@frithly/core');
    const [u] = await db.insert(users).values({ email: 'health@t.test' }).returning();
    const [ws] = await db.insert(workspaces).values({ name: 'H', ownerId: u.id, plan: 'pro' }).returning();
    const [mb] = await db.insert(mailboxes).values({ workspaceId: ws.id, email: 'h@h.test', fromName: 'H', provider: 'smtp', secretEnc: encrypt('pw'), config: {} as never }).returning();
    const [co] = await db.insert(companies).values({ workspaceId: ws.id, domain: 'x.test', name: 'X' }).returning();
    const [op] = await db.insert(opportunities).values({ workspaceId: ws.id, companyId: co.id }).returning();
    const [sq] = await db.insert(sequences).values({ workspaceId: ws.id, name: 's', steps: [] }).returning();
    const [en] = await db.insert(enrollments).values({ workspaceId: ws.id, opportunityId: op.id, sequenceId: sq.id, unsubToken: 'tok-health' }).returning();
    const row = (dir: 'in' | 'out', i: number, cls?: string) => ({ workspaceId: ws.id, enrollmentId: en.id, mailboxId: mb.id, direction: dir, messageId: `<${dir}${i}@h>`, fromAddr: 'a@a', toAddr: 'b@b', subject: 's', body: 'b', classification: cls, at: new Date() });
    await db.insert(messages).values(Array.from({ length: 20 }, (_, i) => row('out', i)));
    await db.insert(messages).values([row('in', 1, 'bounce')]);
    const { checkMailboxHealth } = await import('./jobs/poll');
    await checkMailboxHealth(mb);
    expect((await db.select().from(mailboxes).where(eq(mailboxes.id, mb.id)))[0].status).toBe('active'); // 1 in 20 = 5%: not over the line
    await db.insert(messages).values([row('in', 2, 'bounce')]);
    await checkMailboxHealth(mb);
    const [after] = await db.select().from(mailboxes).where(eq(mailboxes.id, mb.id));
    expect(after.status).toBe('paused');
    expect(after.lastError).toMatch(/2 of 20 emails bounced/);
  });

  /** A workspace with one contact mid-sequence, for reply tests. */
  async function thread(tag: string, email: string) {
    const { db, users, workspaces, mailboxes, messages, enrollments, opportunities, companies, contacts, sequences } = await import('@frithly/db');
    const { encrypt } = await import('@frithly/core');
    const [u] = await db.insert(users).values({ email: `${tag}@owner.test` }).returning();
    const [ws] = await db.insert(workspaces).values({ name: tag, ownerId: u.id, plan: 'pro' }).returning();
    const [mb] = await db.insert(mailboxes).values({ workspaceId: ws.id, email: `${tag}@sender.test`, fromName: 'S', provider: 'smtp', secretEnc: encrypt('pw'), config: {} as never }).returning();
    const [co] = await db.insert(companies).values({ workspaceId: ws.id, domain: 'q.test', name: 'Q' }).returning();
    const [ct] = await db.insert(contacts).values({ workspaceId: ws.id, companyId: co.id, name: 'Zoe Quinn', email, emailStatus: 'valid', source: 'smtp' }).returning();
    const [op] = await db.insert(opportunities).values({ workspaceId: ws.id, companyId: co.id, contactId: ct.id, status: 'sequencing' }).returning();
    const [sq] = await db.insert(sequences).values({ workspaceId: ws.id, name: 's', steps: [] }).returning();
    const [en] = await db.insert(enrollments).values({ workspaceId: ws.id, opportunityId: op.id, sequenceId: sq.id, status: 'active', unsubToken: `tok-${tag}` }).returning();
    await db.insert(messages).values({ workspaceId: ws.id, enrollmentId: en.id, mailboxId: mb.id, direction: 'out', messageId: `<out-${tag}@s>`, fromAddr: mb.email, toAddr: email, subject: 'hello', body: 'b', at: new Date() });
    return { ws, mb, en, op };
  }
  const reply = (from: string, text: string, tag: string) => ({ messageId: `<r-${tag}@q>`, inReplyTo: `<out-${tag}@s>`, references: [], from, to: 'x', subject: 'Re: hello', text, at: new Date() });

  it('a "delete my data" reply erases the person in every workspace and blocks them for good', async () => {
    const { db, contacts, enrollments, suppressions, messages, tasks, eq } = await import('@frithly/db');
    const a = await thread('era', 'zoe@q.test');
    const b = await thread('erb', 'Zoe@q.test');
    const { handleIncoming } = await import('./jobs/poll');
    await handleIncoming(a.mb, [reply('zoe@q.test', 'Please delete my data and do not contact me.', 'era')]);
    expect((await db.select().from(contacts)).filter((c) => c.email?.toLowerCase() === 'zoe@q.test')).toHaveLength(0);
    expect((await db.select().from(enrollments).where(eq(enrollments.id, b.en.id)))[0].status).toBe('stopped');
    expect((await db.select().from(suppressions)).some((s) => s.email === 'zoe@q.test' && s.workspaceId === null)).toBe(true);
    expect((await db.select().from(messages)).filter((m) => m.toAddr.toLowerCase() === 'zoe@q.test' || m.fromAddr.toLowerCase() === 'zoe@q.test')).toHaveLength(0);
    expect((await db.select().from(tasks).where(eq(tasks.workspaceId, a.ws.id)))[0].title).toMatch(/delete their data/);
  });

  it('"where did you get my email?" gives the user a ready answer', async () => {
    const { db, tasks, eq } = await import('@frithly/db');
    const t = await thread('src', 'max@q.test');
    const { handleIncoming } = await import('./jobs/poll');
    await handleIncoming(t.mb, [reply('max@q.test', 'Who is this? Where did you get my email?', 'src')]);
    const [task] = await db.select().from(tasks).where(eq(tasks.workspaceId, t.ws.id));
    expect(task.title).toMatch(/asked where you found their details/);
    expect(task.note).toMatch(/checked with your company’s own mail server/);
  });

  it('deletes contacts nobody engaged with after a year, keeps the ones who replied', async () => {
    const { db, contacts, eq } = await import('@frithly/db');
    const old = new Date(Date.now() - 400 * 86_400_000);
    const t = await thread('ret', 'kept@q.test');
    const { handleIncoming } = await import('./jobs/poll');
    await handleIncoming(t.mb, [reply('kept@q.test', 'Sounds interesting, tell me more', 'ret')]);
    await db.update(contacts).set({ createdAt: old }).where(eq(contacts.workspaceId, t.ws.id));
    const [co] = await db.select({ id: contacts.companyId }).from(contacts).where(eq(contacts.workspaceId, t.ws.id));
    await db.insert(contacts).values([
      { workspaceId: t.ws.id, companyId: co.id, name: 'Old Quiet', email: 'quiet@q.test', createdAt: old },
      { workspaceId: t.ws.id, companyId: co.id, name: 'New Quiet', email: 'fresh@q.test' },
    ]);
    const { pruneUnengaged } = await import('./lib');
    await pruneUnengaged();
    const names = (await db.select().from(contacts).where(eq(contacts.workspaceId, t.ws.id))).map((c) => c.name).sort();
    expect(names).toEqual(['New Quiet', 'Zoe Quinn']);
  });

  it('CRM sync: creates company, person and deal once, moves the stage, adds new emails as notes', async () => {
    const { db, opportunities, messages, workspaces, eq } = await import('@frithly/db');
    const { encrypt } = await import('@frithly/core');
    const { CrmError } = await import('@frithly/engine');
    const t = await thread('crm', 'ava@q.test');
    await db.update(opportunities).set({ status: 'replied' }).where(eq(opportunities.id, t.op.id));
    await db.update(workspaces).set({ crm: { provider: 'hubspot', tokenEnc: encrypt('x'), account: 'HubSpot account 1', connectedAt: new Date().toISOString() } }).where(eq(workspaces.id, t.ws.id));
    const made: string[] = [];
    let n = 0;
    const fake = {
      verify: async () => 'ok',
      company: async () => { made.push('company'); return `c${++n}`; },
      person: async () => { made.push('person'); return `p${++n}`; },
      deal: async (d: { stage: string; existingId?: string | null }) => { made.push(d.existingId ? `move:${d.stage}` : `deal:${d.stage}`); return d.existingId ?? `d${++n}`; },
      note: async (x: { text: string }) => { made.push(`note:${x.text.split(':')[0]}`); return `n${++n}`; },
    };
    const { syncWorkspace } = await import('./jobs/crm');
    const ws = async () => (await db.select().from(workspaces).where(eq(workspaces.id, t.ws.id)))[0];
    await syncWorkspace(await ws(), fake);
    expect(made).toEqual(['company', 'person', 'deal:replied', 'note:Sent from Frithly']);
    made.length = 0;
    await syncWorkspace(await ws(), fake);
    expect(made).toEqual([]); // nothing changed: nothing sent, nothing duplicated
    await db.update(opportunities).set({ status: 'meeting' }).where(eq(opportunities.id, t.op.id));
    const [out] = await db.select().from(messages).where(eq(messages.toAddr, 'ava@q.test'));
    await db.insert(messages).values({ ...out, id: undefined as never, direction: 'in', messageId: '<crm-r@q>', fromAddr: 'ava@q.test', toAddr: out.fromAddr, body: 'Thursday works', at: new Date() });
    await syncWorkspace(await ws(), fake);
    expect(made).toEqual(['move:meeting', 'note:Reply']);
    expect((await ws()).crm?.lastSyncAt).toBeTruthy();
    // A refused token pauses the sync and tells the user.
    await db.update(opportunities).set({ status: 'won' }).where(eq(opportunities.id, t.op.id));
    await syncWorkspace(await ws(), { ...fake, deal: async () => { throw new CrmError('nope', 401); } });
    expect((await ws()).crm).toMatchObject({ paused: true, lastError: expect.stringMatching(/refused the access token/) });
  });

  it('a calendar meeting with a contact (or their colleague) moves the company to Meeting once', async () => {
    const { db, opportunities, enrollments, deals, tasks, eq } = await import('@frithly/db');
    const { calendars } = await import('./jobs/integrations');
    const t = await thread('cal', 'mia@q.test');
    const meeting = { id: 'ev1', start: '2026-12-10T09:00:00Z', title: 'Intro call', emails: ['someone@gmail.com', 'boss@q.test'] }; // a colleague, same domain
    await calendars(t.ws, 'calendly', async () => [meeting]);
    await calendars(t.ws, 'calendly', async () => [meeting]); // seen before: nothing new
    expect((await db.select().from(opportunities).where(eq(opportunities.id, t.op.id)))[0].status).toBe('meeting');
    expect((await db.select().from(enrollments).where(eq(enrollments.id, t.en.id)))[0]).toMatchObject({ status: 'stopped', stoppedReason: 'meeting booked' });
    expect((await db.select().from(deals).where(eq(deals.opportunityId, t.op.id)))[0].stage).toBe('Meeting');
    expect((await db.select().from(tasks).where(eq(tasks.opportunityId, t.op.id)))).toHaveLength(1);
    // Kept as a meeting for the Calendar page, and moved when the invite moves (no second task).
    const { meetings } = await import('@frithly/db');
    await calendars(t.ws, 'calendly', async () => [{ ...meeting, start: '2026-12-11T10:00:00Z', end: '2026-12-11T10:30:00Z', join: 'https://meet.google.com/x' }]);
    const ms = await db.select().from(meetings).where(eq(meetings.opportunityId, t.op.id));
    expect(ms).toHaveLength(1);
    expect(ms[0]).toMatchObject({ provider: 'calendly', extId: 'ev1', joinUrl: 'https://meet.google.com/x' });
    expect(ms[0].startsAt.toISOString()).toBe('2026-12-11T10:00:00.000Z');
    expect((await db.select().from(tasks).where(eq(tasks.opportunityId, t.op.id)))).toHaveLength(1);
    // A meeting with only personal addresses matches nobody.
    const u = await thread('cal2', 'max@q.test');
    await calendars(u.ws, 'google', async () => [{ id: 'ev2', start: '', title: 'x', emails: ['max@gmail.com'] }]);
    expect((await db.select().from(opportunities).where(eq(opportunities.id, u.op.id)))[0].status).toBe('sequencing');
    // ...and nothing about it is stored.
    expect(await db.select().from(meetings).where(eq(meetings.workspaceId, u.ws.id))).toHaveLength(0);
  });

  it('Slack gets good news once; Zapier gets every event once; a dead link is flagged', async () => {
    const { db, opportunities, messages, workspaces, eq } = await import('@frithly/db');
    const { encrypt } = await import('@frithly/core');
    const { sendEvents } = await import('./jobs/integrations');
    const t = await thread('hooks', 'ann@q.test');
    const [out] = await db.select().from(messages).where(eq(messages.toAddr, 'ann@q.test'));
    await db.insert(messages).values({ ...out, id: undefined as never, direction: 'in', messageId: '<h-r@q>', fromAddr: 'ann@q.test', toAddr: out.fromAddr, body: 'Sounds good <3, send times\n\nOn Mon, X wrote:\n> hello', classification: 'interested', at: new Date() });
    await db.update(opportunities).set({ status: 'replied' }).where(eq(opportunities.id, t.op.id));
    const integ = { slack: { enc: encrypt('https://hooks.slack.com/services/T/B/x'), addedAt: '' }, zapier: { enc: encrypt('https://hooks.zapier.com/hooks/catch/1/abc/'), addedAt: '' } };
    await db.update(workspaces).set({ integrations: integ }).where(eq(workspaces.id, t.ws.id));
    const posts: { host: string; body: any }[] = [];
    let status = 200;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { posts.push({ host: new URL(url).host, body: JSON.parse(String(init.body)) }); return new Response('ok', { status }); });
    const ws = async () => (await db.select().from(workspaces).where(eq(workspaces.id, t.ws.id)))[0];
    await sendEvents(await ws(), integ);
    await sendEvents(await ws(), integ);
    expect(posts.map((p) => p.host)).toEqual(['hooks.slack.com', 'hooks.zapier.com']);
    expect(posts[0].body.text).toContain('“Sounds good &lt;3, send times”');
    expect(posts[1].body).toMatchObject({ event: 'reply', company: { domain: 'q.test' }, person: { email: 'ann@q.test' }, reply: { type: 'interested' } });
    posts.length = 0;
    await db.update(opportunities).set({ status: 'lost' }).where(eq(opportunities.id, t.op.id));
    await sendEvents(await ws(), integ);
    expect(posts.map((p) => p.host)).toEqual(['hooks.zapier.com']); // losses aren't posted to Slack
    status = 404;
    await db.update(opportunities).set({ status: 'won' }).where(eq(opportunities.id, t.op.id));
    await sendEvents(await ws(), integ);
    expect((await ws()).integrations?.slack?.lastError).toMatch(/Paste a new one/);
    vi.unstubAllGlobals();
  });

  it('follow-ups use a related signal found since the last email, else fall back', async () => {
    const { db, signals, eq } = await import('@frithly/db');
    const { relatedFreshSignal } = await import('./jobs/send');
    const t = await thread('fresh', 'eve@q.test');
    const lastSent = new Date(Date.now() - 2 * 864e5);
    const add = (fp: string, category: string, subtype: string, seenAt: Date) =>
      db.insert(signals).values({ workspaceId: t.ws.id, companyId: t.op.companyId, type: 'hiring', label: fp, fingerprint: `${t.ws.id}-${fp}`, category, subtype, seenAt }).returning().then((r) => r[0]);
    const original = await add('ops role', 'HIRING_PAIN', 'ops_hire', new Date(Date.now() - 10 * 864e5));
    expect(await relatedFreshSignal(t.op.companyId, original, lastSent)).toBeNull(); // nothing new: plain follow-up
    await add('older ops role', 'HIRING_PAIN', 'ops_hire', new Date(Date.now() - 5 * 864e5)); // before the last email
    await add('new office', 'EXPANSION', 'new_office', new Date()); // new, but unrelated
    await add('layoffs', 'DISQUALIFIER', 'ops_hire', new Date()); // never a reason to write
    expect(await relatedFreshSignal(t.op.companyId, original, lastSent)).toBeNull();
    const fresh = await add('second ops role', 'HIRING_PAIN', 'ops_lead', new Date());
    expect((await relatedFreshSignal(t.op.companyId, original, lastSent))?.id).toBe(fresh.id);
    await db.delete(signals).where(eq(signals.companyId, t.op.companyId));
  });
});
