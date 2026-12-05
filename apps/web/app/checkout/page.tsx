import { PaddleCheckout } from './paddle';

export const metadata = { title: 'Checkout · Frithly', robots: { index: false } };
export const dynamic = 'force-dynamic';

/**
 * Paddle's "default payment link": checkout links point here with ?_ptxn=<transaction>, and Paddle.js opens the
 * payment overlay for it. Set https://frithly.com/checkout as the default payment link in Paddle.
 */
export default function Checkout() {
  const app = process.env.APP_URL ?? 'http://localhost:3000';
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div className="card pad col" style={{ maxWidth: 420, gap: 8, textAlign: 'center' }}>
        <h1 style={{ fontSize: 20 }}>Opening secure checkout…</h1>
        <p className="mut sm" style={{ margin: 0 }}>Payments are handled by Paddle, our reseller, who also sends your invoices and handles sales tax.</p>
        <a className="sm" href="/app/billing">Back to billing</a>
        <PaddleCheckout token={process.env.PADDLE_CLIENT_TOKEN ?? ''} sandbox={process.env.PADDLE_ENV !== 'live'} done={`${app}/app/billing?done=1`} back={`${app}/app/billing`} />
      </div>
    </main>
  );
}
