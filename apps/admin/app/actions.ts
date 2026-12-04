'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import Stripe from 'stripe';
import { ADDONS, PLANS, sha256, token, type PlanKey } from '@frithly/core';
import { adminImpersonations, adminNotes, and, companies, credits, db, eq, mailboxes, ne, orgs, sql, workspaces, type SQL } from '@/lib/db';
import { audit, requireAdmin, signIn, signOut } from '@/lib/auth';
import { boss } from '@/lib/queue';
import { getSetting, putSetting, type Costs, type Sending } from '@/lib/settings';

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const int = (f: FormData, k: string) => Math.trunc(Number(f.get(k) ?? 0)) || 0;
/** Back to the page with a one-line result (server-action errors are hidden in production, so results travel in the URL). */
function done(path: string, msg: string): never {
  revalidatePath(path);
  redirect(`${path}?msg=${encodeURIComponent(msg)}`);
}
async function ws(id: string) {
  const [w] = await db.select().from(workspaces).where(eq(workspaces.id, id));
  if (!w) throw new Error('Workspace not found');
  return w;
}
const wsPath = (id: string) => `/customers/${id}`;

/* ---------- sign-in ---------- */
export async function loginAction(f: FormData) {
  const err = await signIn(str(f, 'email'), String(f.get('password') ?? ''), str(f, 'code'));
  if (err) redirect(`/login?e=${encodeURIComponent(err)}`);
  redirect('/');
}
export async function logoutAction() {
  await signOut();
  redirect('/login');
}

/* ---------- customers ---------- */
/** "View as user": a one-time ticket the customer app spends within 2 minutes; the session it opens is read-only and ends after 1 hour. */
export async function viewAs(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const t = token(32);
  await db.insert(adminImpersonations).values({ id: sha256(t), admin: a.email, userId: w.ownerId, workspaceId: w.id, expiresAt: new Date(Date.now() + 120_000) });
  await audit(a.email, 'impersonate.ticket', { workspaceId: w.id, target: w.ownerId });
  redirect(`${process.env.APP_URL ?? 'http://localhost:3000'}/api/admin/enter?t=${t}`);
}

export async function setPlan(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const plan = str(f, 'plan') as typeof w.plan;
  if (!['trial', 'starter', 'pro', 'agency', 'expired'].includes(plan)) throw new Error('Unknown plan');
  if (w.suspended) done(wsPath(w.id), 'Lift the suspension first.');
  await db.update(workspaces).set({ plan }).where(eq(workspaces.id, w.id));
  await audit(a.email, 'plan.set', { workspaceId: w.id, before: { plan: w.plan }, after: { plan } });
  done(wsPath(w.id), `Plan set to ${PLANS[plan as PlanKey]?.name ?? 'Expired'}.${w.stripeSubscriptionId ? ' Their Stripe subscription will set it back on its next change.' : ''}`);
}

export async function extendTrial(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const days = Math.min(90, Math.max(1, int(f, 'days')));
  const from = w.trialEndsAt && w.trialEndsAt > new Date() ? w.trialEndsAt : new Date();
  const until = new Date(from.getTime() + days * 86_400_000);
  await db.update(workspaces).set({ trialEndsAt: until, ...(w.plan === 'expired' && !w.stripeSubscriptionId && !w.suspended ? { plan: 'trial' as const } : {}) }).where(eq(workspaces.id, w.id));
  await audit(a.email, 'trial.extend', { workspaceId: w.id, before: { trialEndsAt: w.trialEndsAt, plan: w.plan }, after: { trialEndsAt: until, days } });
  done(wsPath(w.id), `Trial runs until ${until.toDateString()}.`);
}

/** month: adds to this month's allowance (gone next month). pack: never expires, like a bought top-up. */
export async function grantLookups(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const n = Math.min(100_000, Math.max(1, int(f, 'n')));
  const pack = str(f, 'kind') === 'pack';
  await db.insert(credits).values({ workspaceId: w.id, delta: n, reason: pack ? 'pack:bonus' : 'Free lookups from Frithly (this month)' });
  await audit(a.email, 'lookups.grant', { workspaceId: w.id, after: { n, kind: pack ? 'never expire' : 'this month' } });
  done(wsPath(w.id), `${n} lookups added${pack ? ', never expire' : ' for this month'}.`);
}

/** Free extras on top of what Stripe bills. Kept apart (bonus) so a Stripe sync adds them back. */
export async function setBonus(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const next: Record<string, number> = {};
  for (const k of ['opportunities', 'mailbox', 'seat'] as const) {
    const v = Math.min(ADDONS[k].max * 3, Math.max(0, int(f, k)));
    if (v) next[k] = v;
  }
  const addons = { ...w.addons };
  for (const k of new Set([...Object.keys(w.bonus), ...Object.keys(next)])) {
    const v = (addons[k] ?? 0) - (w.bonus[k] ?? 0) + (next[k] ?? 0);
    if (v > 0) addons[k] = v; else delete addons[k];
  }
  await db.update(workspaces).set({ bonus: next, addons }).where(eq(workspaces.id, w.id));
  await audit(a.email, 'extras.set', { workspaceId: w.id, before: { bonus: w.bonus, addons: w.addons }, after: { bonus: next, addons } });
  done(wsPath(w.id), 'Free extras saved.');
}

/** A percent-off coupon on their Stripe subscription, for a number of months. */
export async function applyDiscount(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const pctOff = Math.min(100, Math.max(1, int(f, 'pct'))), months = Math.min(24, Math.max(1, int(f, 'months')));
  if (!w.stripeSubscriptionId || !process.env.STRIPE_SECRET_KEY) done(wsPath(w.id), 'No Stripe subscription (or STRIPE_SECRET_KEY not set).');
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
  const c = await stripe.coupons.create({ percent_off: pctOff, duration: 'repeating', duration_in_months: months, name: `Frithly ${pctOff}% × ${months} mo` });
  await stripe.subscriptions.update(w.stripeSubscriptionId!, { discounts: [{ coupon: c.id }] });
  await audit(a.email, 'discount.apply', { workspaceId: w.id, after: { pctOff, months, coupon: c.id } });
  done(wsPath(w.id), `${pctOff}% off for ${months} months applied in Stripe.`);
}

export async function suspend(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const reason = str(f, 'reason') || 'No reason given';
  if (w.suspended) done(wsPath(w.id), 'Already suspended.');
  const s = { at: new Date().toISOString(), reason, by: a.email, plan: w.plan };
  // Expired is what every worker job already skips: nothing is scanned, sent or looked up.
  await db.update(workspaces).set({ suspended: s, plan: 'expired' }).where(eq(workspaces.id, w.id));
  await audit(a.email, 'workspace.suspend', { workspaceId: w.id, before: { plan: w.plan }, after: s });
  done(wsPath(w.id), 'Suspended. Nothing runs for this workspace and its users see a paused notice.');
}
export async function unsuspend(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  if (!w.suspended) done(wsPath(w.id), 'Not suspended.');
  const plan = w.suspended.plan as typeof w.plan;
  await db.update(workspaces).set({ suspended: null, plan }).where(eq(workspaces.id, w.id));
  await audit(a.email, 'workspace.unsuspend', { workspaceId: w.id, before: w.suspended, after: { plan } });
  done(wsPath(w.id), `Suspension lifted; back on ${PLANS[plan as PlanKey]?.name ?? plan}.`);
}

export async function resetOnboarding(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  await db.update(workspaces).set({ onboardedAt: null }).where(eq(workspaces.id, w.id));
  await audit(a.email, 'onboarding.reset', { workspaceId: w.id, before: { onboardedAt: w.onboardedAt } });
  done(wsPath(w.id), 'Onboarding reset: they see setup again on next visit. Their data is kept.');
}

export async function retune(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  await (await boss()).send('learn-workspace', { wsId: w.id }, { singletonKey: w.id, retryLimit: 1 });
  await audit(a.email, 'retune.run', { workspaceId: w.id });
  done(wsPath(w.id), 'Re-tuning queued; it runs within a minute.');
}

/** Clear integration errors so the next sync tries again, and pull calendars now. */
export async function resync(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const ints = { ...(w.integrations ?? {}) } as Record<string, unknown>;
  for (const k of Object.keys(ints)) if (ints[k] && typeof ints[k] === 'object') ints[k] = { ...(ints[k] as object), lastError: null };
  await db.update(workspaces).set({ integrations: ints as typeof w.integrations, crm: w.crm ? { ...w.crm, lastError: null } : w.crm }).where(eq(workspaces.id, w.id));
  await (await boss()).send('calendar-sync', { wsId: w.id }, { singletonKey: w.id, retryLimit: 1 });
  await audit(a.email, 'integrations.resync', { workspaceId: w.id });
  done(wsPath(w.id), 'Errors cleared and a sync queued. If a token is truly expired, the error comes back and they need to reconnect.');
}

export async function addNote(f: FormData) {
  const a = await requireAdmin();
  const w = await ws(str(f, 'ws'));
  const body = str(f, 'body').slice(0, 4000);
  if (body) {
    await db.insert(adminNotes).values({ workspaceId: w.id, admin: a.email, body });
    await audit(a.email, 'note.add', { workspaceId: w.id, after: { body } });
  }
  done(wsPath(w.id), 'Note saved.');
}

export async function unpauseMailbox(f: FormData) {
  const a = await requireAdmin();
  const [m] = await db.select().from(mailboxes).where(eq(mailboxes.id, str(f, 'id')));
  if (!m) throw new Error('Mailbox not found');
  await db.update(mailboxes).set({ status: 'active', lastError: null }).where(eq(mailboxes.id, m.id));
  await audit(a.email, 'mailbox.unpause', { workspaceId: m.workspaceId, target: m.email, before: { status: m.status, lastError: m.lastError }, after: { status: 'active' } });
  done(str(f, 'back') || '/sending', `${m.email} sends again.`);
}
export async function pauseMailbox(f: FormData) {
  const a = await requireAdmin();
  const [m] = await db.select().from(mailboxes).where(eq(mailboxes.id, str(f, 'id')));
  if (!m) throw new Error('Mailbox not found');
  const why = 'Paused by Frithly support. Reply to our email or contact hello@frithly.com.';
  await db.update(mailboxes).set({ status: 'paused', lastError: why }).where(eq(mailboxes.id, m.id));
  await audit(a.email, 'mailbox.pause', { workspaceId: m.workspaceId, target: m.email, before: { status: m.status }, after: { status: 'paused' } });
  done(str(f, 'back') || '/sending', `${m.email} paused.`);
}

/* ---------- sending circuit breaker ---------- */
export async function setSending(f: FormData) {
  const a = await requireAdmin();
  const before = await getSetting<Sending>('sending', {});
  const next: Sending = { all: f.get('all') === 'on', providers: ['google', 'microsoft', 'smtp'].filter((p) => f.get(p) === 'on'), reason: str(f, 'reason') };
  await putSetting('sending', next, a.email);
  await audit(a.email, 'sending.switch', { before, after: next });
  done('/sending', next.all ? 'All sending is stopped.' : next.providers?.length ? `Paused: ${next.providers.join(', ')}.` : 'Sending is on.');
}

export async function setCosts(f: FormData) {
  const a = await requireAdmin();
  const next: Costs = { aiDraft: Number(f.get('aiDraft')) || 0, emailLookup: Number(f.get('emailLookup')) || 0, phoneFound: Number(f.get('phoneFound')) || 0, fitCheck: Number(f.get('fitCheck')) || 0 };
  await audit(a.email, 'costs.set', { before: await getSetting('costs', null), after: next });
  await putSetting('costs', next, a.email);
  done('/', 'Unit costs saved.');
}

/* ---------- signal engine ---------- */
const cleanDomain = (s: string) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0].trim();

/** Into the shared pool; with a raise it's drawn as a FUNDING signal like a Form D filing. */
export async function addToPool(f: FormData) {
  const a = await requireAdmin();
  const domain = cleanDomain(str(f, 'domain'));
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) done('/engine', 'That is not a domain.');
  const fundedAt = str(f, 'fundedAt') ? new Date(str(f, 'fundedAt')) : null;
  const v = { domain, name: str(f, 'name') || null, source: 'manual', status: 'active' as const, retiredReason: null, lastSeen: new Date(), fundedAt, fundingAmount: int(f, 'amount') || null, fundingUrl: str(f, 'url') || null };
  const [before] = await db.select().from(orgs).where(eq(orgs.domain, domain));
  await db.insert(orgs).values(v).onConflictDoUpdate({ target: orgs.domain, set: v });
  await audit(a.email, 'pool.add', { target: domain, before: before ?? null, after: v });
  done('/engine', `${domain} is in the pool${fundedAt ? ' with its raise' : ''}.`);
}

/** Never discovered again for anyone; companies already found (not ones a customer imported) stop being watched. */
export async function blockDomain(f: FormData) {
  const a = await requireAdmin();
  const domain = cleanDomain(str(f, 'domain'));
  if (!domain) done('/engine', 'Enter a domain.');
  const why = `Blocked by Frithly: ${str(f, 'reason') || 'noisy or dead'}`;
  await db.insert(orgs).values({ domain, status: 'retired', retiredReason: why }).onConflictDoUpdate({ target: orgs.domain, set: { status: 'retired', retiredReason: why } });
  const hit = await db.update(companies).set({ fit: 'no', fitReasons: why, fitCheckedAt: new Date() }).where(and(eq(companies.domain, domain), ne(companies.source, 'import'))).returning({ id: companies.id });
  await audit(a.email, 'domain.block', { target: domain, after: { reason: why, companies: hit.length } });
  done('/engine', `${domain} blocked; ${hit.length} watched ${hit.length === 1 ? 'copy' : 'copies'} stopped.`);
}
export async function unblockDomain(f: FormData) {
  const a = await requireAdmin();
  const domain = str(f, 'domain');
  await db.update(orgs).set({ status: 'active', retiredReason: null, failCount: 0 }).where(eq(orgs.domain, domain));
  // Their fit gets checked again on the next discovery pass.
  await db.update(companies).set({ fit: null, fitReasons: null, fitCheckedAt: null }).where(and(eq(companies.domain, domain), eq(companies.fit, 'no')));
  await audit(a.email, 'domain.unblock', { target: domain });
  done('/engine', `${domain} unblocked.`);
}

/* ---------- jobs ---------- */
export async function jobAction(f: FormData) {
  const a = await requireAdmin();
  const b = await boss();
  const q = str(f, 'queue'), id = str(f, 'id'), op = str(f, 'op');
  if (op === 'retry') await b.retry(q, id);
  else if (op === 'delete') await b.deleteJob(q, id);
  else if (op === 'retry-all' || op === 'purge') {
    const rows = await db.execute<{ id: string }>(sqlFailed(q));
    const ids = rows.map((r) => r.id);
    if (ids.length) await (op === 'purge' ? b.deleteJob(q, ids) : b.retry(q, ids));
  } else throw new Error('Unknown job action');
  await audit(a.email, `job.${op}`, { target: id ? `${q}:${id}` : q });
  done('/jobs', op === 'retry' ? 'Job queued again.' : op === 'delete' ? 'Job deleted.' : op === 'purge' ? `Failed ${q} jobs deleted.` : `Failed ${q} jobs queued again.`);
}
const sqlFailed = (q: string): SQL => sql`select id from pgboss.job where name = ${q} and state = 'failed' limit 500`;

