/** Plans and limits. Prices in USD. Keep in sync with Stripe price IDs in env. */
export type PlanKey = 'trial' | 'starter' | 'pro' | 'agency';

export type Analytics = 'basic' | 'standard' | 'full' | 'team';

export interface Plan {
  key: PlanKey;
  name: string;
  usd: number | null;
  /** First-month intro price. */
  offerUsd?: number;
  yearlyUsd?: number;
  /** New companies shown per day. */
  daily: number;
  /** New companies (opportunities) per month. The trial's number covers all 14 days. */
  month: number;
  /** Mailboxes included. */
  mailboxes: number;
  /** Extra lookup credits a month (the trial's number is for the whole trial). */
  lookupCredits: number;
  seats: number;
  trialDays?: number;
  /** Autopilot sending (send without approval inside the user's limits). */
  autopilot: boolean;
  /** Lookalikes of companies that replied, booked or won. */
  lookalikes: boolean;
  /** Monthly re-tuning of which buying moments to favour, from results. */
  retune: boolean;
  /** Hot companies checked twice a day instead of daily. */
  priority: boolean;
  analytics: Analytics;
  /** Not-a-fit swaps: a fixed number (trial) or a share of the monthly companies. */
  nofitSwaps: { count: number } | { pct: number };
}

export const PLANS: Record<PlanKey, Plan> = {
  trial: { key: 'trial', name: 'Free trial', usd: 0, daily: 10, month: 50, mailboxes: 1, lookupCredits: 25, seats: 1, trialDays: 14,
    autopilot: false, lookalikes: false, retune: false, priority: false, analytics: 'basic', nofitSwaps: { count: 5 } },
  starter: { key: 'starter', name: 'Starter', usd: 69, offerUsd: 49, yearlyUsd: 690, daily: 10, month: 250, mailboxes: 2, lookupCredits: 500, seats: 1,
    autopilot: false, lookalikes: true, retune: false, priority: false, analytics: 'standard', nofitSwaps: { pct: 10 } },
  pro: { key: 'pro', name: 'Pro', usd: 179, offerUsd: 139, yearlyUsd: 1790, daily: 25, month: 650, mailboxes: 4, lookupCredits: 1500, seats: 3,
    autopilot: true, lookalikes: true, retune: true, priority: true, analytics: 'full', nofitSwaps: { pct: 10 } },
  // Key stays 'agency' so existing workspaces and Stripe metadata keep working; sold as Scale.
  agency: { key: 'agency', name: 'Scale', usd: 399, yearlyUsd: 3990, daily: 60, month: 1600, mailboxes: 10, lookupCredits: 4000, seats: 10,
    autopilot: true, lookalikes: true, retune: true, priority: true, analytics: 'team', nofitSwaps: { pct: 10 } },
};

/** The first-month intro price, per plan, as a Stripe coupon amount (Starter $69 to $49, Pro $179 to $139). */
export const FIRST_MONTH_OFF_USD: Partial<Record<PlanKey, number>> = { starter: 20, pro: 40 };

/** Recurring add-ons, per month. */
export const ADDONS = {
  opportunities: { name: '+250 companies a month', usd: 49, max: 4 },
  mailbox: { name: 'Extra mailbox', usd: 8, max: 7 },
  seat: { name: 'Extra team seat', usd: 12, max: 10 },
  linkedinAuto: { name: 'LinkedIn automation', usd: 29, max: 1 },
} as const;

/** The one top-up: 1,000 lookups, one time, never expire (up to 100 phone reveals or 1,000 emails). No phone add-on, no second meter. */
export const CREDIT_PACK = { name: '1,000 lookups', credits: 1000, usd: 49 } as const;

/**
 * What a lookup costs. Companies on the daily list (and their main email) cost nothing: they're in the monthly
 * company allowance. Charged only for a result: no verified email or phone found, nothing taken; a bounce is refunded.
 */
export const LOOKUP_COST = { email: 1, phone: 10 } as const;

/** Not-a-fit swaps allowed this month (or for the whole trial). */
export function nofitSwapCap(plan: PlanKey, addons: Partial<Record<keyof typeof ADDONS, number>> = {}) {
  const p = PLANS[plan], s = p.nofitSwaps;
  return 'count' in s ? s.count : Math.floor(((p.month + 250 * (addons.opportunities ?? 0)) * s.pct) / 100);
}

/** Days of the 14-day trial on which a batch of 10 companies is released (5 batches, 50 companies). */
export const TRIAL_RELEASE_DAYS = [0, 2, 4, 7, 10];

export function planLimits(plan: PlanKey, addons: Partial<Record<keyof typeof ADDONS, number>> = {}) {
  const p = PLANS[plan];
  return {
    ...p,
    month: p.month + 250 * (addons.opportunities ?? 0),
    mailboxes: p.mailboxes + (addons.mailbox ?? 0),
    seats: p.seats + (addons.seat ?? 0),
    linkedinAuto: (addons.linkedinAuto ?? 0) > 0,
  };
}

/** Lookup credits: a company lookup costs 1, finding an email costs 1; bounced emails refund theirs. */
export const CREDIT_COST = { company: 1, email: 1 } as const;
