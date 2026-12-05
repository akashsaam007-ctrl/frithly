import Link from 'next/link';

export const metadata = { title: 'Refund policy · Frithly' };

/** Refund terms Paddle's merchant review asks for. Paddle is the reseller, so Paddle issues refunds. */
export default function Refund() {
  return (
    <div className="lp" style={{ maxWidth: 760, padding: '40px 20px' }}>
      <Link href="/" className="brand" style={{ padding: 0 }}><img src="/landing/logo-amber.png" alt="" />Frithly</Link>
      <h1 style={{ margin: '24px 0 12px' }}>Refund policy</h1>
      <div className="stack sm">
        <p>Our order process is conducted by our online reseller Paddle.com. Paddle is the Merchant of Record for all our orders, handles payments, sales tax and invoices, and issues refunds.</p>
        <p><b>First payment.</b> If Frithly isn’t right for you, ask within 14 days of your first paid plan payment and we refund it in full.</p>
        <p><b>Renewals.</b> You can cancel at any time from Billing; your plan runs to the end of the period you paid for. If a renewal charged you by mistake, ask within 7 days and we refund it when the new period hasn’t been used.</p>
        <p><b>Lookup top-ups.</b> Unused top-ups are refundable within 14 days of purchase. Lookups that found an email or phone number can’t be returned; lookups that found nothing were never charged.</p>
        <p><b>Add-ons.</b> Extra companies, mailboxes and seats are charged pro rata when added and stop at the end of the period when removed.</p>
        <p>To ask for a refund, reply to your Paddle receipt or email <a href="mailto:billing@frithly.com">billing@frithly.com</a> with the email address you signed up with. Refunds go back to the original payment method, usually within 5 to 10 business days.</p>
      </div>
    </div>
  );
}
