import 'server-only';
import { db, eq, or, workspaces } from '@frithly/db';

/**
 * Payments through Paddle (merchant of record: Paddle handles tax and invoices).
 * PADDLE_ENV=live uses the live API; anything else uses the sandbox.
 */
type WS = typeof workspaces.$inferSelect;
const base = () => (process.env.PADDLE_ENV === 'live' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com');

export async function paddle<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const key = process.env.PADDLE_API_KEY;
  if (!key) throw new Error('Payments are not set up yet (PADDLE_API_KEY).');
  const r = await fetch(base() + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const j = (await r.json().catch(() => ({}))) as { data?: T; error?: { detail?: string; code?: string } };
  if (!r.ok) throw new Error(`Paddle ${r.status}: ${j.error?.detail ?? j.error?.code ?? 'request failed'}`);
  return j.data as T;
}

export const PRICE_IDS = {
  starter: () => process.env.PADDLE_PRICE_STARTER ?? '',
  pro: () => process.env.PADDLE_PRICE_PRO ?? '',
  agency: () => process.env.PADDLE_PRICE_SCALE ?? '',
  starter_yearly: () => process.env.PADDLE_PRICE_STARTER_YEARLY ?? '',
  pro_yearly: () => process.env.PADDLE_PRICE_PRO_YEARLY ?? '',
  agency_yearly: () => process.env.PADDLE_PRICE_SCALE_YEARLY ?? '',
};
export type CheckoutPlan = keyof typeof PRICE_IDS;

/** First-month offers as Paddle discounts (flat, once): Starter $20 off, Pro $40 off. Scale has none. */
const FIRST_MONTH_DISCOUNT: Partial<Record<CheckoutPlan, () => string>> = {
  starter: () => process.env.PADDLE_DISCOUNT_STARTER_FIRST_MONTH ?? '',
  pro: () => process.env.PADDLE_DISCOUNT_PRO_FIRST_MONTH ?? '',
};

/** Recurring add-on prices, keyed like ADDONS in @frithly/core. */
export const ADDON_PRICE = {
  opportunities: () => process.env.PADDLE_PRICE_ADDON_OPPORTUNITIES ?? '',
  mailbox: () => process.env.PADDLE_PRICE_ADDON_MAILBOX ?? '',
  seat: () => process.env.PADDLE_PRICE_ADDON_SEAT ?? '',
  linkedinAuto: () => process.env.PADDLE_PRICE_ADDON_LINKEDIN ?? '',
};

export function planFromPrice(priceId: string): 'starter' | 'pro' | 'agency' | null {
  if ([PRICE_IDS.starter(), PRICE_IDS.starter_yearly()].includes(priceId)) return 'starter';
  if ([PRICE_IDS.pro(), PRICE_IDS.pro_yearly()].includes(priceId)) return 'pro';
  if ([PRICE_IDS.agency(), PRICE_IDS.agency_yearly()].includes(priceId)) return 'agency';
  return null;
}

/** Their Paddle customer: saved one, or found by email (Paddle keeps one per email), or a new one. */
async function customerFor(ws: WS, email: string) {
  if (ws.billingCustomerId) return ws.billingCustomerId;
  const found = await paddle<{ id: string }[]>(`/customers?email=${encodeURIComponent(email)}`);
  const id = found[0]?.id ?? (await paddle<{ id: string }>('/customers', 'POST', { email, name: ws.name, custom_data: { workspaceId: ws.id } })).id;
  await db.update(workspaces).set({ billingCustomerId: id }).where(eq(workspaces.id, ws.id));
  return id;
}

/** A checkout link for these items: Paddle's hosted payment opens on our /checkout page (Paddle.js). */
async function checkoutFor(ws: WS, email: string, items: { price_id: string; quantity: number }[], custom: Record<string, string>, discountId?: string) {
  const app = process.env.APP_URL ?? 'http://localhost:3000';
  const tx = await paddle<{ checkout: { url: string | null } | null }>('/transactions', 'POST', {
    items,
    customer_id: await customerFor(ws, email),
    custom_data: { workspaceId: ws.id, ...custom },
    ...(discountId ? { discount_id: discountId } : {}),
    checkout: { url: `${app}/checkout` },
  });
  if (!tx.checkout?.url) throw new Error('Paddle returned no checkout link. Is frithly.com approved as a checkout domain?');
  return tx.checkout.url;
}

/** A plan: new subscribers go to checkout (with the first-month offer on monthly); subscribers switch in place. */
export async function checkoutUrl(ws: WS, email: string, plan: CheckoutPlan) {
  const price = PRICE_IDS[plan]();
  if (!price) throw new Error('This plan is not set up in Paddle yet.');
  if (ws.billingSubscriptionId) {
    await setItems(ws.billingSubscriptionId, (items) => [...items.filter((i) => !planFromPrice(i.price_id)), { price_id: price, quantity: 1 }]);
    return '/app/billing?changed=1';
  }
  const offer = !plan.endsWith('_yearly') ? FIRST_MONTH_DISCOUNT[plan]?.() : '';
  return checkoutFor(ws, email, [{ price_id: price, quantity: 1 }], { kind: 'plan' }, offer || undefined);
}

/** One-off top-up of 1,000 lookups. The webhook adds them when the payment completes. */
export async function creditPackUrl(ws: WS, email: string) {
  const price = process.env.PADDLE_PRICE_CREDIT_PACK ?? '';
  if (!price) throw new Error('The top-up is not set up in Paddle yet.');
  return checkoutFor(ws, email, [{ price_id: price, quantity: 1 }], { kind: 'credit_pack' });
}

/** Paddle's customer portal: payment method, invoices, cancel. Links are short-lived, so made on each click. */
export async function portalUrl(ws: WS) {
  const s = await paddle<{ urls: { general: { overview: string } } }>(`/customers/${ws.billingCustomerId}/portal-sessions`, 'POST',
    ws.billingSubscriptionId ? { subscription_ids: [ws.billingSubscriptionId] } : {});
  return s.urls.general.overview;
}

interface PaddleSub {
  id: string;
  status: 'active' | 'trialing' | 'past_due' | 'paused' | 'canceled';
  customer_id: string;
  custom_data?: { workspaceId?: string } | null;
  items: { price: { id: string }; quantity: number }[];
  current_billing_period?: { ends_at: string } | null;
}

/**
 * Change a subscription's items. Paddle replaces the whole list, so every item is sent each time.
 * Charged pro rata right away; on a failed payment the change doesn't happen.
 */
export async function setItems(subId: string, edit: (items: { price_id: string; quantity: number }[]) => { price_id: string; quantity: number }[]) {
  const sub = await paddle<PaddleSub>(`/subscriptions/${subId}`);
  const items = edit(sub.items.map((i) => ({ price_id: i.price.id, quantity: i.quantity })));
  const next = await paddle<PaddleSub>(`/subscriptions/${subId}`, 'PATCH', { items, proration_billing_mode: 'prorated_immediately' });
  await syncSubscription(next);
}

/** Read plan and add-on quantities off a subscription and save them on the workspace. */
export async function syncSubscription(sub: PaddleSub) {
  const [ws] = await db.select().from(workspaces).where(
    sub.custom_data?.workspaceId ? eq(workspaces.id, sub.custom_data.workspaceId) : or(eq(workspaces.billingSubscriptionId, sub.id), eq(workspaces.billingCustomerId, sub.customer_id)),
  );
  if (!ws) return;
  let plan: 'starter' | 'pro' | 'agency' | null = null;
  const addons: Record<string, number> = {};
  for (const it of sub.items) {
    plan ??= planFromPrice(it.price.id);
    for (const [k, f] of Object.entries(ADDON_PRICE)) if (f() && f() === it.price.id) addons[k] = it.quantity ?? 1;
  }
  const active = ['active', 'trialing', 'past_due'].includes(sub.status);
  // Extras granted from the admin app ride on top of what Paddle bills for.
  const paid = active ? addons : {};
  for (const [k, n] of Object.entries(ws.bonus ?? {})) paid[k] = (paid[k] ?? 0) + n;
  const next = active && plan ? plan : 'expired';
  await db.update(workspaces).set({
    // A suspended workspace stays stopped; the plan Paddle says is kept for when it's lifted.
    plan: ws.suspended ? 'expired' : next,
    ...(ws.suspended ? { suspended: { ...ws.suspended, plan: next } } : {}),
    billingCustomerId: sub.customer_id,
    billingSubscriptionId: active ? sub.id : null,
    addons: paid,
    periodEndsAt: sub.current_billing_period?.ends_at ? new Date(sub.current_billing_period.ends_at) : null,
  }).where(eq(workspaces.id, ws.id));
}


export { verifyPaddle } from '@frithly/core';
