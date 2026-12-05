import { ADDONS, PLANS, planLimits, type PlanKey } from './plans';

/**
 * Growth rules shared by the admin app, the founder digest and the customer app: how healthy a workspace is,
 * which trials are close to buying or slipping, which paid workspaces are ready for the next plan, and the one
 * nudge a customer sees. Pure, so every surface judges the same way.
 */

/** What we know about one workspace's use. Collected by workspaceFacts in @frithly/db. */
export interface WsFacts {
  id: string;
  name: string;
  plan: string;
  paying: boolean;
  trialEndsAt: Date | null;
  createdAt: Date;
  addons: Record<string, number>;
  lastSeen: Date | null;
  /** Page views per day for the last 15 days, oldest first (index 14 = today). */
  daily: number[];
  billingViews14: number;
  lastBillingView: Date | null;
  mailboxes: number;
  sentTotal: number;
  sent14: number;
  replies14: number;
  meetings30: number;
  bounced14: number;
  /** This month (or the whole trial): companies released and lookups spent. */
  companiesUsed: number;
  lookupsUsed: number;
  packsBought: number;
  seatsUsed: number;
}

const DAY = 86_400_000;
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const daysSince = (d: Date | null, now = Date.now()) => (d ? Math.floor((now - d.getTime()) / DAY) : null);
export const views7 = (f: WsFacts) => sum(f.daily.slice(-7));

/* ---------- health ---------- */
export type Band = 'healthy' | 'watch' | 'risk';
export interface Health { score: number; band: Band; reasons: string[] }

/** 0–100 from being around, sending, getting replies and meetings, minus bounces. */
export function healthScore(f: WsFacts, now = Date.now()): Health {
  const seen = daysSince(f.lastSeen, now);
  const reasons: string[] = [];
  let s = 0;
  if (seen !== null && seen <= 1) s += 25; else if (seen !== null && seen <= 3) s += 18; else if (seen !== null && seen <= 7) s += 10;
  else reasons.push(seen === null ? 'Never came back after signing up' : `Not seen for ${seen} days`);
  if (f.mailboxes) s += 10; else reasons.push('No mailbox connected');
  if (f.sent14 >= 20) s += 20; else if (f.sent14 > 0) s += 10; else reasons.push('Sent nothing in 14 days');
  if (f.replies14 >= 3) s += 15; else if (f.replies14 > 0) s += 8; else if (f.sent14 >= 20) reasons.push('No replies in 14 days');
  if (f.meetings30 > 0) s += 20; else if (f.sent14 > 0) reasons.push('No meetings in 30 days');
  const v = views7(f);
  if (v >= 15) s += 10; else if (v >= 3) s += 5;
  const br = f.sent14 ? f.bounced14 / f.sent14 : 0;
  if (br > 0.05) { s -= 15; reasons.push(`${Math.round(br * 100)}% of emails bounced`); } else if (br > 0.02) s -= 5;
  const score = Math.max(0, Math.min(100, s));
  return { score, band: score >= 70 ? 'healthy' : score >= 40 ? 'watch' : 'risk', reasons };
}

/* ---------- trials ---------- */
export type TrialStage = 'hot' | 'risk' | 'ok';
export interface TrialStatus { stage: TrialStage; daysLeft: number; reasons: string[] }

/** hot: close to buying (looked at billing, booked meetings, busy near the end). risk: stuck or gone quiet. */
export function trialStatus(f: WsFacts, now = Date.now()): TrialStatus | null {
  if (f.plan !== 'trial' || f.paying) return null;
  const daysLeft = f.trialEndsAt ? Math.max(0, Math.ceil((f.trialEndsAt.getTime() - now) / DAY)) : 0;
  const age = daysSince(f.createdAt, now) ?? 0;
  const seen = daysSince(f.lastSeen, now);
  const hot: string[] = [], risk: string[] = [];
  if (f.billingViews14) hot.push(`Looked at billing ${f.billingViews14}×${f.lastBillingView ? ` (last ${daysSince(f.lastBillingView, now) === 0 ? 'today' : `${daysSince(f.lastBillingView, now)}d ago`})` : ''}`);
  if (f.meetings30) hot.push(`${f.meetings30} meeting${f.meetings30 > 1 ? 's' : ''} booked`);
  if (f.replies14) hot.push(`${f.replies14} repl${f.replies14 > 1 ? 'ies' : 'y'}`);
  if (daysLeft <= 3 && views7(f) >= 10) hot.push(`Busy, ${daysLeft} day${daysLeft === 1 ? '' : 's'} left`);
  if (age >= 1 && !f.mailboxes) risk.push('No mailbox connected');
  if (age >= 2 && !f.sentTotal) risk.push('Hasn’t sent an email');
  if (seen === null || seen >= 3) risk.push(seen === null ? 'Never came back' : `Not seen for ${seen} days`);
  if (daysLeft <= 3 && !hot.length) risk.push(`Trial ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`);
  // Interest beats inactivity: someone reading billing is a buyer even if they haven't sent yet.
  if (hot.length && (f.billingViews14 || f.meetings30 || risk.length <= 1)) return { stage: 'hot', daysLeft, reasons: [...hot, ...risk] };
  if (risk.length) return { stage: 'risk', daysLeft, reasons: risk };
  return { stage: 'ok', daysLeft, reasons: [] };
}

/* ---------- upgrades ---------- */
const NEXT: Partial<Record<PlanKey, PlanKey>> = { starter: 'pro', pro: 'agency' };
export interface UpgradeSignal { to: PlanKey; reasons: string[]; strength: number }

/** A paid workspace pressing on its plan: companies or lookups nearly used up, top-ups bought, mailboxes or seats full. */
export function upgradeSignal(f: WsFacts): UpgradeSignal | null {
  if (!f.paying) return null;
  const to = NEXT[f.plan as PlanKey];
  if (!to) return null;
  const lim = planLimits(f.plan as PlanKey, f.addons);
  const reasons: string[] = [];
  let strength = 0;
  const cu = f.companiesUsed / Math.max(1, lim.month), lu = f.lookupsUsed / Math.max(1, lim.lookupCredits);
  if (cu >= 0.9) { reasons.push(`Used ${Math.round(cu * 100)}% of ${lim.month} companies this month`); strength += 2; }
  if (lu >= 0.9) { reasons.push(`Used ${Math.round(lu * 100)}% of ${lim.lookupCredits} lookups`); strength += 2; }
  if (f.packsBought) { reasons.push(`Bought ${f.packsBought} top-up${f.packsBought > 1 ? 's' : ''}`); strength += 1 + f.packsBought; }
  if ((f.addons.opportunities ?? 0) >= 2) { reasons.push(`Pays for ${f.addons.opportunities} extra company blocks`); strength += 2; }
  if (f.mailboxes >= lim.mailboxes) { reasons.push(`All ${lim.mailboxes} mailboxes in use`); strength += 1; }
  if (f.seatsUsed >= lim.seats && lim.seats > 1) { reasons.push(`All ${lim.seats} seats in use`); strength += 1; }
  if (f.billingViews14 && reasons.length) { reasons.push('Looked at billing recently'); strength += 1; }
  if (!reasons.length) return null;
  // Paying for add-ons that the next plan includes is the clearest case: say what it'd cost them.
  const now = (PLANS[f.plan as PlanKey].usd ?? 0) + Object.entries(f.addons).reduce((a, [k, n]) => a + (ADDONS[k as keyof typeof ADDONS]?.usd ?? 0) * n, 0);
  if (now >= (PLANS[to].usd ?? 0) * 0.8) { reasons.push(`Pays $${now}/mo now; ${PLANS[to].name} is $${PLANS[to].usd}`); strength += 2; }
  return { to, reasons, strength };
}

/* ---------- spikes and drops ---------- */
export interface Change { kind: 'spike' | 'drop'; text: string }

/** Today or yesterday far above their usual day, or a busy workspace gone silent for 3 days. */
export function usageChange(f: WsFacts): Change | null {
  const base = f.daily.slice(0, 12), recent = f.daily.slice(-2), last3 = f.daily.slice(-3);
  const avg = sum(base) / Math.max(1, base.length);
  const peak = Math.max(...recent);
  if (peak >= 20 && peak >= avg * 3) return { kind: 'spike', text: `${peak} page views in a day, usually ${Math.round(avg)}` };
  const before = sum(f.daily.slice(4, 11)) / 7;
  if (before >= 5 && sum(last3) === 0) return { kind: 'drop', text: `Was using it ~${Math.round(before)} times a day, silent for 3 days` };
  return null;
}

/* ---------- the customer's nudge ---------- */
export interface NudgeInput {
  plan: string;
  trialLeft: number | null;
  used: number;
  limit: number;
  credits: number;
  creditsTotal: number;
  meetings30?: number;
}
export interface Nudge { id: string; text: string; cta: string; href: string }

/** At most one, at the moment it's true: trial ending, or a limit nearly reached. id changes when the reason does, so a dismissal doesn't hide the next one. */
export function nudgeFor(n: NudgeInput): Nudge | null {
  if (n.plan === 'trial' && n.trialLeft !== null && n.trialLeft <= 3) {
    const left = n.trialLeft === 0 ? 'ends today' : `ends in ${n.trialLeft} day${n.trialLeft === 1 ? '' : 's'}`;
    return { id: `trial-${n.trialLeft}`, text: `Your trial ${left}. Pick a plan to keep your accounts, sequences and replies running.${n.meetings30 ? ` You’ve booked ${n.meetings30} meeting${n.meetings30 > 1 ? 's' : ''} so far.` : ''}`, cta: 'Choose a plan', href: '/app/billing' };
  }
  const next = NEXT[n.plan as PlanKey];
  if (next && n.limit && n.used / n.limit >= 0.9) {
    return { id: `companies-${n.plan}-${new Date().toISOString().slice(0, 7)}`, text: `You’ve used ${n.used} of ${n.limit} companies this month. ${PLANS[next].name} gives ${PLANS[next].month} a month.`, cta: `See ${PLANS[next].name}`, href: '/app/billing' };
  }
  if (next && n.creditsTotal && n.credits <= n.creditsTotal * 0.1) {
    return { id: `lookups-${n.plan}-${new Date().toISOString().slice(0, 7)}`, text: `Only ${n.credits} lookups left this month. ${PLANS[next].name} includes ${PLANS[next].lookupCredits.toLocaleString()} a month, or top up 1,000 for $49.`, cta: 'Options', href: '/app/billing' };
  }
  return null;
}

/* ---------- emails from you ---------- */
export type Outreach = 'checkin' | 'stuck' | 'convert' | 'upgrade';

/** A short, personal draft from the founder. Edited before sending; never sent on its own. */
export function founderEmail(kind: Outreach, o: { first: string; company: string; reasons: string[]; daysLeft?: number; to?: PlanKey; founder: string }) {
  const hi = `Hi ${o.first || 'there'},`;
  const sig = `\n\n${o.founder}\nFounder, Frithly`;
  switch (kind) {
    case 'stuck':
      return { subject: 'getting your first emails out', body: `${hi}\n\nI noticed ${o.company} hasn’t ${o.reasons.some((r) => /mailbox/i.test(r)) ? 'connected a mailbox' : 'sent its first emails'} yet. Usually it’s one small thing in the way. What stopped you? I’m happy to set it up with you in ten minutes.${sig}` };
    case 'convert':
      return { subject: `your trial${o.daysLeft !== undefined ? `, ${o.daysLeft} days left` : ''}`, body: `${hi}\n\nYour trial ${o.daysLeft === 0 ? 'ends today' : `ends in ${o.daysLeft} day${o.daysLeft === 1 ? '' : 's'}`}. If anything is holding you back from picking a plan, tell me and I’ll sort it. Would a few more days help you see results first?${sig}` };
    case 'upgrade':
      return { subject: `more room for ${o.company.toLowerCase()}`, body: `${hi}\n\nYou’re close to the limits of your plan (${o.reasons[0]?.toLowerCase() ?? 'busy month'}). ${o.to ? `${PLANS[o.to].name} gives you ${PLANS[o.to].month} companies and ${PLANS[o.to].lookupCredits.toLocaleString()} lookups a month` : 'The next plan gives you more room'}, so nothing waits until next month. Want me to switch you over?${sig}` };
    default:
      return { subject: 'quick check-in', body: `${hi}\n\nHow is Frithly working for ${o.company} so far? If something is confusing or missing, reply and tell me. I read every answer.${sig}` };
  }
}

/* ---------- money ---------- */
/** List-price monthly revenue: plan plus paid add-ons (free extras and coupons not counted). */
export function mrrOf(w: { plan: string; billingSubscriptionId: string | null; addons: Record<string, number>; bonus?: Record<string, number> }) {
  if (!['starter', 'pro', 'agency'].includes(w.plan) || !w.billingSubscriptionId) return 0;
  let n = PLANS[w.plan as PlanKey].usd ?? 0;
  for (const [k, q] of Object.entries(w.addons)) n += (ADDONS[k as keyof typeof ADDONS]?.usd ?? 0) * Math.max(0, q - (w.bonus?.[k] ?? 0));
  return n;
}

/* ---------- feature flags ---------- */
export interface Flag { all?: boolean; workspaces?: string[]; note?: string }
export const flagOn = (flags: Record<string, Flag> | null | undefined, name: string, wsId: string) => {
  const f = flags?.[name];
  return !!f && (!!f.all || !!f.workspaces?.includes(wsId));
};
export const flagsFor = (flags: Record<string, Flag> | null | undefined, wsId: string) => Object.keys(flags ?? {}).filter((n) => flagOn(flags, n, wsId));

/* ---------- costs ---------- */
/** Your unit costs in USD (editable in the admin app). leadmagicCredit: what one LeadMagic credit costs you on your plan. */
export interface UnitCosts { aiDraft: number; emailLookup: number; phoneFound: number; fitCheck: number; leadmagicCredit?: number }
export const DEFAULT_COSTS: UnitCosts = { aiDraft: 0.01, emailLookup: 0.03, phoneFound: 0.3, fitCheck: 0.005, leadmagicCredit: 0.01 };
export interface Units { ai: number; email: number; phone: number; fit: number; credits: number }

/**
 * Cost of one workspace's month. With real totals (Anthropic spend, LeadMagic credits used) each workspace gets its
 * share of the real bill by its usage; without them, your unit estimates.
 */
export function costOf(u: Units, c: UnitCosts, real?: { anthropicUsd: number; leadmagicUsd: number; aiUnitsAll: number; creditsAll: number } | null) {
  if (real && (real.anthropicUsd || real.leadmagicUsd)) {
    const ai = real.aiUnitsAll ? (real.anthropicUsd * (u.ai + u.fit)) / real.aiUnitsAll : 0;
    const lm = real.creditsAll ? (real.leadmagicUsd * u.credits) / real.creditsAll : 0;
    return { usd: ai + lm, real: true };
  }
  return { usd: u.ai * c.aiDraft + u.email * c.emailLookup + u.phone * c.phoneFound + u.fit * c.fitCheck, real: false };
}
