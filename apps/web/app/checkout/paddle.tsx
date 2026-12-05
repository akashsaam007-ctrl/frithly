'use client';
import { useEffect } from 'react';

type PaddleJs = {
  Environment: { set: (e: string) => void };
  Initialize: (o: { token: string; checkout?: { settings: { successUrl: string; displayMode: 'overlay' } }; eventCallback?: (e: { name?: string }) => void }) => void;
};

/** Loads Paddle.js; it sees ?_ptxn in the address and opens the payment overlay for that transaction. */
export function PaddleCheckout({ token, sandbox, done, back }: { token: string; sandbox: boolean; done: string; back: string }) {
  useEffect(() => {
    if (!token) return;
    const s = document.createElement('script');
    s.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
    s.onload = () => {
      const P = (window as unknown as { Paddle: PaddleJs }).Paddle;
      if (sandbox) P.Environment.set('sandbox');
      P.Initialize({
        token,
        checkout: { settings: { successUrl: done, displayMode: 'overlay' } },
        // Closing the overlay without paying goes back to billing.
        eventCallback: (e) => { if (e.name === 'checkout.closed') location.href = back; },
      });
    };
    document.body.appendChild(s);
  }, [token, sandbox, done, back]);
  return token ? null : <p className="sm" style={{ color: 'var(--bad)' }}>Payments aren’t set up yet.</p>;
}
