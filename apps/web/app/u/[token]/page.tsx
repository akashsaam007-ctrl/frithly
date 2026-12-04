import { contacts, db, eq, enrollments, opportunities, workspaces } from '@/lib/db';
import { unsubscribe } from './action';

/** Where the recipient's details came from, in plain words. Required for EU/UK recipients (GDPR art. 14). */
function sourceText(src: string | null | undefined) {
  const s = (src ?? '').toLowerCase();
  if (s === 'smtp' || s === 'pattern') return 'Your work email follows your company’s email format and was checked with your company’s own mail server. No email was sent to check it.';
  if (s === 'prospeo' || s === 'icypeas' || s === 'leadmagic' || s === 'findymail') return `Your work email came from ${s[0].toUpperCase()}${s.slice(1)}, a business contact data provider.`;
  if (s === 'manual' || s === 'import' || s === 'csv') return 'Your work email was added by the sender.';
  return 'Your work email comes from public business sources.';
}

export default async function Unsub({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const [e] = await db.select({ id: enrollments.id, ws: enrollments.workspaceId, opp: enrollments.opportunityId }).from(enrollments).where(eq(enrollments.unsubToken, token));
  const [ws] = e ? await db.select({ name: workspaces.name, brand: workspaces.brand, sending: workspaces.sending, website: workspaces.website }).from(workspaces).where(eq(workspaces.id, e.ws)) : [];
  const [opp] = e ? await db.select({ contactId: opportunities.contactId }).from(opportunities).where(eq(opportunities.id, e.opp)) : [];
  const [ct] = opp?.contactId ? await db.select({ source: contacts.source }).from(contacts).where(eq(contacts.id, opp.contactId)) : [];

  const sender = ws && (
    <div className="row g12" style={{ alignItems: 'center' }}>
      {ws.brand?.logo
        ? <img src={ws.brand.logo} alt="" style={{ height: 36, maxWidth: 120, objectFit: 'contain' }} />
        : <span style={{ width: 36, height: 36, borderRadius: 8, background: '#EEEBF5', display: 'grid', placeItems: 'center', fontWeight: 600 }}>{ws.name[0]}</span>}
      <div className="col" style={{ lineHeight: 1.3 }}>
        <strong>{ws.name}</strong>
        {ws.sending?.postalAddress && <span className="xs mut">{ws.sending.postalAddress}</span>}
      </div>
    </div>
  );

  const details = ws && (
    <details className="xs mut" style={{ marginTop: 8 }}>
      <summary style={{ cursor: 'pointer' }}>Where did they get my details?</summary>
      <div className="stack" style={{ marginTop: 8 }}>
        <p>{ws.name} contacted you about something related to your role. Your name and role were on your company’s public website. {sourceText(ct?.source)}</p>
        <p>They use Frithly, a tool for finding companies and writing to them, which holds your name, role, work email and company only to make this contact possible. Unsubscribing stops {ws.name} and everyone else using Frithly from contacting you.</p>
        <p>To see or delete what is held about you, email privacy@frithly.com. It is handled within a month.</p>
      </div>
    </details>
  );

  return (
    <div className="center">
      <div className="authcard stack">
        {sender}
        {sp.done ? (
          <><h1 style={{ fontSize: 22 }}>You’re unsubscribed</h1><p className="mut">You won’t get any more emails from {ws?.name ?? 'this sender'}, or from anyone else using Frithly.</p>{details}</>
        ) : e ? (
          <form action={unsubscribe} className="stack">
            <input type="hidden" name="token" value={token} />
            <h1 style={{ fontSize: 22 }}>Stop these emails?</h1>
            <p className="mut">One click and you won’t hear from {ws?.name ?? 'this sender'} again.</p>
            <button className="btn pri lg">Unsubscribe</button>
            {details}
          </form>
        ) : (
          <><h1 style={{ fontSize: 22 }}>Link not found</h1><p className="mut">Reply “unsubscribe” to the email and the sender will be stopped automatically.</p></>
        )}
      </div>
    </div>
  );
}
