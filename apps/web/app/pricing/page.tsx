import Link from 'next/link';
import { ADDONS, CREDIT_PACK, PLANS, planLimits, type PlanKey } from '@frithly/core';

export const metadata = { title: 'Pricing · Frithly' };

/** Public pricing, readable even while the teaser is up (Paddle's review needs it). Numbers come from @frithly/core. */
export default function Pricing() {
  const plans: PlanKey[] = ['starter', 'pro', 'agency'];
  const trial = planLimits('trial', {});
  return (
    <div className="lp" style={{ maxWidth: 880, padding: '40px 20px' }}>
      <Link href="/" className="brand" style={{ padding: 0 }}><img src="/landing/logo-amber.png" alt="" />Frithly</Link>
      <h1 style={{ margin: '24px 0 6px' }}>Pricing</h1>
      <p className="sm mut" style={{ margin: '0 0 20px' }}>Prices in USD, billed monthly or yearly (two months free). Free {trial.trialDays ?? 14}-day trial with {trial.month} companies and {trial.lookupCredits} lookups, no card needed. Sales tax added where it applies.</p>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        {plans.map((k) => {
          const p = PLANS[k], l = planLimits(k, {});
          return (
            <div key={k} className="card pad col" style={{ gap: 6 }}>
              <strong>{p.name}</strong>
              <div><span style={{ fontSize: 28, fontWeight: 650 }}>${p.usd}</span><span className="sm mut"> / month</span></div>
              <span className="xs mut">${p.yearlyUsd} a year{p.offerUsd ? ` · first month $${p.offerUsd}` : ''}</span>
              <ul className="sm" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                <li>{l.month.toLocaleString()} new companies a month</li>
                <li>{l.lookupCredits.toLocaleString()} lookups a month</li>
                <li>{l.mailboxes} mailboxes, {l.seats} {l.seats === 1 ? 'seat' : 'seats'}</li>
              </ul>
            </div>
          );
        })}
      </div>
      <h2 style={{ margin: '28px 0 8px', fontSize: 18 }}>Add-ons and top-ups</h2>
      <ul className="sm">
        {(['opportunities', 'mailbox', 'seat'] as const).map((k) => <li key={k}>{ADDONS[k].name}: ${ADDONS[k].usd} a month</li>)}
        <li>{CREDIT_PACK.credits.toLocaleString()} lookups: ${CREDIT_PACK.usd} once, never expire</li>
      </ul>
      <p className="sm mut">A lookup is charged only when something is found: 1 for a verified email, 10 for a phone number. Daily companies and their main email cost no lookups. See the <Link href="/refund">refund policy</Link> and <Link href="/terms">terms</Link>.</p>
    </div>
  );
}
