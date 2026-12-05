import {
  DEFAULT_COSTS, PLANS, costOf, healthScore, mrrOf, trialStatus, upgradeSignal, usageChange, type PlanKey, type UnitCosts,
} from '@frithly/core';
import {
  activity, adminSettings, and, rateLimits, securityEvents, companies, count, credits, db, eq, gte, isNotNull, like, lt, mailboxes, monthKey, sql, billingEvents, usage, workspaceFacts, workspaces,
} from '@frithly/db';
import { anthropicMonthUsd, leadmagicCredits, postSlack, sendSystemMail } from '@frithly/engine';
import { adminSetting, log } from '../lib';

/**
 * The founder's early warning: urgent alerts (Slack + email, each once), a morning digest, and the Monday report.
 * ALERT_SLACK_WEBHOOK: a Slack incoming webhook. ALERT_EMAIL (or ADMIN_EMAIL): where email goes. ADMIN_URL: links.
 */
const ADMIN = () => (process.env.ADMIN_URL ?? 'https://admin.frithly.com').replace(/\/$/, '');
const TO = () => process.env.ALERT_EMAIL ?? process.env.ADMIN_EMAIL ?? '';

async function putSetting(key: string, value: unknown) {
  await db.insert(adminSettings).values({ key, value, updatedBy: 'worker' }).onConflictDoUpdate({ target: adminSettings.key, set: { value, updatedAt: new Date() } });
}

/** Slack first (it reaches the phone), email as well; one failing never stops the other. */
export async function notify(subject: string, text: string, opts: { slack?: boolean; email?: boolean } = {}) {
  const hook = process.env.ALERT_SLACK_WEBHOOK;
  if (hook && opts.slack !== false) await postSlack(hook, `*${subject}*\n${text}`).catch((e) => log('alert', `slack failed: ${(e as Error).message}`));
  if (TO() && opts.email !== false) await sendSystemMail(TO(), `Frithly: ${subject}`, text).catch((e) => log('alert', `email failed: ${(e as Error).message}`));
}

/* ---------- urgent alerts, every 5 minutes ---------- */
const STALL_MIN: Record<string, number> = { 'send-tick': 10, 'poll-tick': 30, 'scan-tick': 90, 'release-tick': 180 };

export async function founderAlerts() {
  // A dead worker can't report itself: ping an outside monitor (healthchecks.io) that alerts when the pings stop.
  if (process.env.HEARTBEAT_URL) await fetch(process.env.HEARTBEAT_URL, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  const sent = await adminSetting<Record<string, string>>('alerted', {});
  const now = Date.now(), today = new Date().toISOString().slice(0, 10);
  const fresh: { key: string; line: string }[] = [];
  const live = new Set<string>();
  const want = (key: string, line: string) => { live.add(key); if (!sent[key]) fresh.push({ key, line }); };

  // Jobs that stopped finishing while this worker is up (stuck, not dead).
  try {
    const rows = await db.execute<{ name: string; last: string | null; failed: number }>(sql`
      select name, max(completed_on) filter (where state = 'completed') as last,
        count(*) filter (where state = 'failed' and completed_on > now() - interval '1 hour')::int as failed
      from pgboss.job group by name`);
    for (const r of rows) {
      const lim = STALL_MIN[r.name];
      if (lim && r.last && now - new Date(r.last).getTime() > lim * 60_000) want(`stall:${r.name}:${today}`, `${r.name} hasn't finished for ${Math.round((now - new Date(r.last).getTime()) / 60_000)} min`);
    }
    const failed = rows.reduce((a, r) => a + r.failed, 0);
    if (failed >= 10) want(`failed:${new Date().toISOString().slice(0, 13)}`, `${failed} jobs failed in the last hour`);
  } catch { /* queue tables not there yet */ }

  for (const m of await db.select({ id: mailboxes.id, email: mailboxes.email, err: mailboxes.lastError, ws: workspaces.name }).from(mailboxes)
    .innerJoin(workspaces, eq(workspaces.id, mailboxes.workspaceId)).where(and(eq(mailboxes.status, 'paused'), like(mailboxes.lastError, 'Paused automatically%')))) {
    want(`mbpause:${m.id}`, `${m.ws}: ${m.email} paused for bounces (${m.err})`);
  }
  for (const e of await db.select().from(billingEvents).where(and(eq(billingEvents.type, 'transaction.payment_failed'), gte(billingEvents.createdAt, new Date(now - 86_400_000))))) {
    want(`pay:${e.id}`, `A payment failed (Paddle event ${e.id})`);
  }
  for (const w of await db.select().from(workspaces)) {
    for (const [k, v] of Object.entries(w.integrations ?? {})) if (v && typeof v === 'object' && 'lastError' in v && v.lastError) want(`int:${w.id}:${k}`, `${w.name}: ${k} broke (${String(v.lastError).slice(0, 120)})`);
    if (w.crm?.lastError) want(`int:${w.id}:crm`, `${w.name}: CRM sync broke (${w.crm.lastError.slice(0, 120)})`);
  }

  // A daily AI cap reached: work stopped for that workspace (or everyone) until midnight UTC.
  for (const e of await db.select().from(securityEvents).where(and(eq(securityEvents.kind, 'ai.cap'), gte(securityEvents.at, new Date(now - 86_400_000))))) {
    const w = e.workspaceId ? (await db.select({ n: workspaces.name }).from(workspaces).where(eq(workspaces.id, e.workspaceId)))[0]?.n : null;
    want(`aicap:${e.workspaceId ?? 'all'}:${today}`, w ? `${w} hit its daily AI limit; its AI work is paused until midnight UTC` : 'The total daily AI limit was hit; all AI work is paused until midnight UTC');
  }

  if (fresh.length) await notify(fresh.length === 1 ? fresh[0].line : `${fresh.length} things need you`, `${fresh.map((f) => `• ${f.line}`).join('\n')}\n\n${ADMIN()}`);
  // Keep keys while the problem lasts (no repeats); drop them once fixed so a new break alerts again. Day keys expire after a week.
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(sent)) if (live.has(k) || (/:\d{4}-\d{2}-\d{2}/.test(k) && now - Date.parse(v) < 7 * 86_400_000)) next[k] = v;
  for (const f of fresh) next[f.key] = new Date().toISOString();
  await putSetting('alerted', next);
}

/* ---------- morning digest, 08:30 IST ---------- */
export async function morningDigest() {
  const facts = await workspaceFacts(db);
  const live = facts.filter((f) => !f.suspended);
  const hot = live.map((f) => ({ f, t: trialStatus(f) })).filter((x) => x.t?.stage === 'hot');
  const risk = live.map((f) => ({ f, t: trialStatus(f) })).filter((x) => x.t?.stage === 'risk');
  const up = live.map((f) => ({ f, u: upgradeSignal(f) })).filter((x) => x.u).sort((a, b) => b.u!.strength - a.u!.strength);
  const ch = live.map((f) => ({ f, c: usageChange(f) })).filter((x) => x.c);
  const quiet = live.filter((f) => f.paying && healthScore(f).band === 'risk');
  const signups = live.filter((f) => Date.now() - f.createdAt.getTime() < 86_400_000).length;
  await snapshotMrr();

  const sec = (title: string, rows: string[]) => (rows.length ? `\n${title}\n${rows.slice(0, 6).map((r) => `• ${r}`).join('\n')}${rows.length > 6 ? `\n• …and ${rows.length - 6} more` : ''}\n` : '');
  const body = [
    `${signups} new signup${signups === 1 ? '' : 's'} in the last day.`,
    sec(`Trials close to buying (${hot.length})`, hot.map((x) => `${x.f.name}, ${x.t!.daysLeft}d left: ${x.t!.reasons.slice(0, 2).join('; ')}`)),
    sec(`Trials slipping (${risk.length})`, risk.map((x) => `${x.f.name}, ${x.t!.daysLeft}d left: ${x.t!.reasons.slice(0, 2).join('; ')}`)),
    sec(`Ready to upgrade (${up.length})`, up.map((x) => `${x.f.name} → ${PLANS[x.u!.to].name}: ${x.u!.reasons[0]}`)),
    sec(`Paying customers going quiet (${quiet.length})`, quiet.map((f) => `${f.name}: ${healthScore(f).reasons.slice(0, 2).join('; ')}`)),
    sec('Usage changes', ch.map((x) => `${x.f.name}: ${x.c!.text}`)),
    `Act on these: ${ADMIN()}/growth`,
  ].join('\n');
  const nothing = !hot.length && !risk.length && !up.length && !quiet.length && !ch.length;
  await notify('morning digest', nothing ? `${body.split('\n')[0]}\nNothing needs you today.` : body);
}

/** Today's list-price MRR, kept 60 days, so the Monday report can compare weeks. */
async function snapshotMrr() {
  const all = await db.select().from(workspaces);
  const hist = await adminSetting<Record<string, number>>('mrrHistory', {});
  hist[new Date().toISOString().slice(0, 10)] = all.reduce((a, w) => a + mrrOf(w), 0);
  const keep = Object.keys(hist).sort().slice(-60);
  await putSetting('mrrHistory', Object.fromEntries(keep.map((k) => [k, hist[k]])));
  return hist;
}

/* ---------- Monday report, 08:45 IST ---------- */
export async function weeklyReport() {
  const wk = new Date(Date.now() - 7 * 86_400_000);
  const hist = await snapshotMrr();
  const days = Object.keys(hist).sort();
  const nowMrr = hist[days[days.length - 1]] ?? 0;
  const weekAgo = days.filter((d) => d <= wk.toISOString().slice(0, 10)).pop();
  const all = await db.select().from(workspaces);
  const ev = await db.select({ type: billingEvents.type, n: count() }).from(billingEvents).where(gte(billingEvents.createdAt, wk)).groupBy(billingEvents.type);
  const n = (t: string) => ev.find((e) => e.type === t)?.n ?? 0;
  const facts = await workspaceFacts(db);
  const margins = await marginRows();
  const broken = all.filter((w) => w.crm?.lastError || Object.values(w.integrations ?? {}).some((v) => v && typeof v === 'object' && 'lastError' in v && v.lastError)).length;
  const lines = [
    `MRR $${nowMrr.toLocaleString()}${weekAgo !== undefined ? ` (${nowMrr - hist[weekAgo] >= 0 ? '+' : ''}$${(nowMrr - hist[weekAgo]).toLocaleString()} on last week)` : ''}`,
    `${all.filter((w) => w.createdAt >= wk).length} signups · ${n('subscription.created')} new subscriptions · ${n('subscription.canceled')} cancellations · ${n('transaction.payment_failed')} failed payments`,
    `${facts.filter((f) => trialStatus(f)?.stage === 'hot').length} trials close to buying, ${facts.filter((f) => trialStatus(f)?.stage === 'risk').length} slipping, ${facts.filter((f) => upgradeSignal(f)).length} customers ready to upgrade`,
    margins.length ? `\nLowest margins this month${margins[0].real ? ' (real costs)' : ' (estimated)'}:\n${margins.slice(0, 5).map((m) => `• ${m.name}: ${m.rev ? `${Math.round(((m.rev - m.cost) / m.rev) * 100)}%` : 'no revenue'}, cost $${m.cost.toFixed(2)}`).join('\n')}` : '',
    broken ? `\n${broken} workspace${broken === 1 ? ' has' : 's have'} a broken integration.` : '',
    `\n${ADMIN()}`,
  ];
  await notify('your week', lines.filter(Boolean).join('\n'));
}

/** Cost and revenue this month per workspace, lowest margin first. */
export async function marginRows() {
  const unit = await adminSetting<UnitCosts>('costs', DEFAULT_COSTS);
  const real = await adminSetting<RealCosts | null>('realCosts', null);
  const ms = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const [all, u, phones, fits, spent] = await Promise.all([
    db.select().from(workspaces),
    db.select().from(usage).where(eq(usage.month, monthKey())),
    db.select({ ws: credits.workspaceId, n: count() }).from(credits).where(and(like(credits.reason, 'Phone for%'), gte(credits.at, ms))).groupBy(credits.workspaceId),
    db.select({ ws: companies.workspaceId, n: count() }).from(companies).where(and(isNotNull(companies.fitCheckedAt), gte(companies.fitCheckedAt, ms))).groupBy(companies.workspaceId),
    db.select({ ws: credits.workspaceId, n: sql<number>`coalesce(-sum(${credits.delta}), 0)::int` }).from(credits).where(and(lt(credits.delta, 0), sql`${credits.reason} not like 'pack%'`, gte(credits.at, ms))).groupBy(credits.workspaceId),
  ]);
  const units = all.map((w) => ({
    w,
    u: { ai: u.find((x) => x.workspaceId === w.id)?.aiDrafts ?? 0, email: u.find((x) => x.workspaceId === w.id)?.paidLookups ?? 0, phone: phones.find((x) => x.ws === w.id)?.n ?? 0, fit: fits.find((x) => x.ws === w.id)?.n ?? 0, credits: spent.find((x) => x.ws === w.id)?.n ?? 0 },
  }));
  const r = real && real.month === monthKey() ? {
    anthropicUsd: real.anthropicUsd ?? 0, leadmagicUsd: (real.lmUsed ?? 0) * (unit.leadmagicCredit ?? 0),
    aiUnitsAll: units.reduce((a, x) => a + x.u.ai + x.u.fit, 0), creditsAll: units.reduce((a, x) => a + x.u.credits, 0),
  } : null;
  return units.map(({ w, u: x }) => { const c = costOf(x, unit, r); return { id: w.id, name: w.name, rev: mrrOf(w), cost: c.usd, real: c.real, units: x }; })
    .filter((m) => m.cost > 0).sort((a, b) => (a.rev ? (a.rev - a.cost) / a.rev : -1) - (b.rev ? (b.rev - b.cost) / b.rev : -1));
}

/* ---------- real costs, every 6 hours ---------- */
export interface RealCosts { month: string; anthropicUsd?: number; anthropicAt?: string; lmBalance?: number; lmUsed?: number; lmAt?: string; error?: string }

export async function costSnapshot() {
  const month = monthKey();
  const prev = await adminSetting<RealCosts | null>('realCosts', null);
  const next: RealCosts = prev?.month === month ? { ...prev, error: undefined } : { month, lmBalance: prev?.lmBalance, lmUsed: 0 };
  const errs: string[] = [];
  if (process.env.ANTHROPIC_ADMIN_KEY) {
    try { next.anthropicUsd = await anthropicMonthUsd(process.env.ANTHROPIC_ADMIN_KEY); next.anthropicAt = new Date().toISOString(); } catch (e) { errs.push((e as Error).message); }
  }
  if (process.env.LEADMAGIC_API_KEY) {
    try {
      const bal = await leadmagicCredits(process.env.LEADMAGIC_API_KEY);
      // Usage = drops in the balance; a rise is a top-up you bought, not negative usage.
      if (next.lmBalance !== undefined && bal < next.lmBalance) next.lmUsed = (next.lmUsed ?? 0) + (next.lmBalance - bal);
      next.lmBalance = bal; next.lmAt = new Date().toISOString();
    } catch (e) { errs.push((e as Error).message); }
  }
  if (errs.length) next.error = errs.join('; ');
  await putSetting('realCosts', next);
}

/* ---------- emails you send from the admin app ---------- */
export async function founderMail(d: { to: string; subject: string; text: string; replyTo?: string }) {
  await sendSystemMail(d.to, d.subject, d.text, d.replyTo);
  log('founder-mail', `sent "${d.subject}" to ${d.to}`);
}

/** Page views and security events older than 180 days go; rate-limit counters older than 2 days too. */
export async function purgeActivity() {
  const old = new Date(Date.now() - 180 * 86_400_000);
  await db.delete(activity).where(lt(activity.at, old));
  await db.delete(securityEvents).where(lt(securityEvents.at, old));
  await db.delete(rateLimits).where(lt(rateLimits.windowStart, new Date(Date.now() - 2 * 86_400_000)));
}

export const planName = (p: string) => PLANS[p as PlanKey]?.name ?? p;
