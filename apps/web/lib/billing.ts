import 'server-only';
import Stripe from 'stripe';
import { db, eq, workspaces } from '@frithly/db';

let _s: Stripe | null = null;
export const stripe = () => (_s ??= new Stripe(process.env.STRIPE_SECRET_KEY ?? ''));

export const PRICE_IDS = {
  starter: () => process.env.STRIPE_PRICE_STARTER ?? '',
  pro: () => process.env.STRIPE_PRICE_PRO ?? '',
  agency: () => process.env.STRIPE_PRICE_SCALE ?? '',
  starter_yearly: () => process.env.STRIPE_PRICE_STARTER_YEARLY ?? '',
  pro_yearly: () => process.env.STRIPE_PRICE_PRO_YEARLY ?? '',
  agency_yearly: () => process.env.STRIPE_PRICE_SCALE_YEARLY ?? '',
};
export type CheckoutPlan = keyof typeof PRICE_IDS;

/** First-month intro coupons (amount off, once): Starter $20 off, Pro $40 off. Scale has none. */
const FIRST_MONTH_COUPON: Partial<Record<CheckoutPlan, () => string>> = {
  starter: () => process.env.STRIPE_COUPON_STARTER_FIRST_MONTH ?? '',
  pro: () => process.env.STRIPE_COUPON_PRO_FIRST_MONTH ?? '',
};

export function planFromPrice(priceId: string): 'starter' | 'pro' | 'agency' | null {
  if ([PRICE_IDS.starter(), PRICE_IDS.starter_yearly()].includes(priceId)) return 'starter';
  if ([PRICE_IDS.pro(), PRICE_IDS.pro_yearly()].includes(priceId)) return 'pro';
  if ([PRICE_IDS.agency(), PRICE_IDS.agency_yearly()].includes(priceId)) return 'agency';
  return null;
}

async function customerFor(ws: typeof workspaces.$inferSelect, email: string) {
  if (ws.stripeCustomerId) return ws.stripeCustomerId;
  const id = (await stripe().customers.create({ email, name: ws.name, metadata: { workspaceId: ws.id } })).id;
  await db.update(workspaces).set({ stripeCustomerId: id }).where(eq(workspaces.id, ws.id));
  return id;
}

/** Stripe Checkout for a plan. The first-month intro coupon applies only to a first monthly subscription. */
export async function checkoutUrl(ws: typeof workspaces.$inferSelect, email: string, plan: CheckoutPlan) {
  const s = stripe();
  const customer = await customerFor(ws, email);
  const first = !ws.stripeSubscriptionId && !plan.endsWith('_yearly');
  const coupon = FIRST_MONTH_COUPON[plan]?.();
  const app = process.env.APP_URL ?? 'http://localhost:3000';
  const session = await s.checkout.sessions.create({
    mode: 'subscription',
    customer,
    line_items: [{ price: PRICE_IDS[plan](), quantity: 1 }],
    ...(first && coupon ? { discounts: [{ coupon }] } : { allow_promotion_codes: true }),
    subscription_data: { metadata: { workspaceId: ws.id } },
    metadata: { workspaceId: ws.id },
    success_url: `${app}/app/billing?done=1`,
    cancel_url: `${app}/app/billing`,
    automatic_tax: { enabled: process.env.STRIPE_AUTOMATIC_TAX === '1' },
    customer_update: { address: 'auto', name: 'auto' },
  });
  return session.url!;
}

/** One-off Checkout for a 1,000-credit top-up. The webhook adds the credits when payment succeeds. */
export async function creditPackUrl(ws: typeof workspaces.$inferSelect, email: string) {
  const price = process.env.STRIPE_PRICE_CREDIT_PACK ?? '';
  if (!price) throw new Error('Credit pack is not set up in Stripe yet.');
  const app = process.env.APP_URL ?? 'http://localhost:3000';
  const session = await stripe().checkout.sessions.create({
    mode: 'payment',
    customer: await customerFor(ws, email),
    line_items: [{ price, quantity: 1 }],
    metadata: { workspaceId: ws.id, kind: 'credit_pack' },
    success_url: `${app}/app/billing?credits=1`,
    cancel_url: `${app}/app/billing`,
    automatic_tax: { enabled: process.env.STRIPE_AUTOMATIC_TAX === '1' },
    customer_update: { address: 'auto', name: 'auto' },
  });
  return session.url!;
}

export async function portalUrl(customer: string) {
  const app = process.env.APP_URL ?? 'http://localhost:3000';
  return (await stripe().billingPortal.sessions.create({ customer, return_url: `${app}/app/billing` })).url;
}

/** Recurring add-on prices in Stripe, keyed like ADDONS in @frithly/core. */
export const ADDON_PRICE = {
  opportunities: () => process.env.STRIPE_PRICE_ADDON_OPPORTUNITIES ?? '',
  mailbox: () => process.env.STRIPE_PRICE_ADDON_MAILBOX ?? '',
  seat: () => process.env.STRIPE_PRICE_ADDON_SEAT ?? '',
  linkedinAuto: () => process.env.STRIPE_PRICE_ADDON_LINKEDIN ?? '',
};

/** Read plan and add-on quantities off a subscription and save them on the workspace. */
export async function syncSubscription(sub: Stripe.Subscription) {
  const workspaceId = sub.metadata.workspaceId;
  if (!workspaceId) return;
  let plan: 'starter' | 'pro' | 'agency' | null = null;
  const addons: Record<string, number> = {};
  for (const it of sub.items.data) {
    plan ??= planFromPrice(it.price.id);
    for (const [k, f] of Object.entries(ADDON_PRICE)) if (f() && f() === it.price.id) addons[k] = it.quantity ?? 1;
  }
  const active = ['active', 'trialing', 'past_due'].includes(sub.status);
  const end = sub.items.data[0]?.current_period_end;
  const [ws] = await db.select({ bonus: workspaces.bonus, suspended: workspaces.suspended }).from(workspaces).where(eq(workspaces.id, workspaceId));
  // Extras granted from the admin app ride on top of what Stripe bills for.
  const paid = active ? addons : {};
  for (const [k, n] of Object.entries(ws?.bonus ?? {})) paid[k] = (paid[k] ?? 0) + n;
  const next = active && plan ? plan : 'expired';
  await db.update(workspaces).set({
    // A suspended workspace stays stopped; the plan Stripe says is kept for when it's lifted.
    plan: ws?.suspended ? 'expired' : next,
    ...(ws?.suspended ? { suspended: { ...ws.suspended, plan: next } } : {}),
    stripeSubscriptionId: active ? sub.id : null,
    addons: paid,
    periodEndsAt: end ? new Date(end * 1000) : null,
  }).where(eq(workspaces.id, workspaceId));
}
