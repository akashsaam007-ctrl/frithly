'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CRMS, type CrmProvider } from '@frithly/core/crm';
import { TopBar, useShell } from '@/components/shell';
import { Steps } from '@/components/ui';
import { connectCalcom, connectCalendly, connectCrm, disconnectCrm, removeIntegration, saveBookingLink, saveHook } from '../actions';

type CrmState = { provider: CrmProvider; account: string; connectedAt: string; lastSyncAt: string | null; lastError: string | null; paused: boolean } | null;

const ORDER = Object.keys(CRMS) as CrmProvider[];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'not yet');
const Av = ({ t, s = 16 }: { t: string; s?: number }) => <span className="av gray" style={{ width: 40, height: 40, fontSize: s, flex: 'none' }}>{t}</span>;

/** The form for one CRM: paste a key, or a sign-in button. */
function ConnectForm({ k, ready, onDone }: { k: CrmProvider; ready: boolean; onDone: () => void }) {
  const { run } = useShell();
  const info = CRMS[k];
  const [v, setV] = useState<Record<string, string>>({});
  const inputs = info.fields.map((f) => (
    <label key={f.key} className="lb">{f.label}
      <input className="inp" name={f.key} value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} required autoComplete="off" spellCheck={false} placeholder={f.placeholder} />
    </label>
  ));
  if (info.kind === 'oauth') {
    if (!ready) return <p className="xs mut" style={{ margin: 0 }}>Sign-in with {info.name} isn’t set up on this server yet.</p>;
    return (
      <form className="col g8" method="get" action={`/api/crm/${k}/start`}>
        <Steps steps={info.steps} />
        {inputs}
        <div className="row g8"><button className="btn s p">Sign in with {info.name}</button><button type="button" className="btn s" onClick={onDone}>Cancel</button></div>
      </form>
    );
  }
  return (
    <form className="col g8" onSubmit={async (e) => { e.preventDefault(); const r = await run(() => connectCrm(k, v)); if (!r.err) onDone(); }}>
      <Steps steps={info.steps} />
      {inputs}
      <div className="row g8"><button className="btn s p">Check and connect</button><button type="button" className="btn s" onClick={onDone}>Cancel</button></div>
    </form>
  );
}

function CrmSection({ crm, ready }: { crm: CrmState; ready: Record<string, boolean> }) {
  const { run } = useShell();
  const [open, setOpen] = useState<CrmProvider | null>(null);
  if (crm) {
    const info = CRMS[crm.provider];
    return (
      <div className="card pad col g12" style={{ gridColumn: '1 / -1' }}>
        <div className="row"><Av t={info.name[0]} /><div className="col"><strong>{info.name}</strong>
          <span className="xs" style={crm.paused ? { color: 'var(--mut)' } : { color: 'var(--ok)', fontWeight: 600 }}>{crm.paused ? 'Paused' : `● Connected · ${crm.account}`}</span></div></div>
        <p className="sm mut" style={{ margin: 0 }}>When a company replies, its company, person and a deal appear in {info.name}, with the emails as notes. The deal moves as it reaches meeting, won or lost. One way: nothing in {info.name} is changed or deleted.</p>
        <p className="xs mut" style={{ margin: 0 }}>Last synced {when(crm.lastSyncAt)}</p>
        {crm.lastError && <div className="err">{crm.lastError}</div>}
        {open === crm.provider && <ConnectForm k={crm.provider} ready={ready[crm.provider]} onDone={() => setOpen(null)} />}
        <div className="row g8">
          {crm.paused && open !== crm.provider && <button className="btn s p" onClick={() => setOpen(crm.provider)}>Reconnect</button>}
          <button className="btn s" onClick={() => run(() => disconnectCrm())}>Disconnect</button>
        </div>
      </div>
    );
  }
  return (
    <div className="card pad col g12" style={{ gridColumn: '1 / -1' }}>
      <div className="col"><strong>Your CRM</strong>
        <p className="sm mut" style={{ margin: '4px 0 0' }}>When a company replies, Frithly adds the company, the person and a deal to your CRM, with the emails as notes, and moves the deal as it reaches meeting, won or lost. One way only: nothing in your CRM is changed or deleted. Connect one CRM.</p></div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))', gap: 8 }}>
        {ORDER.map((k) => (
          <button key={k} className={`btn${open === k ? ' p' : ''}`} style={{ justifyContent: 'flex-start', height: 44 }} aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>{CRMS[k].name}</button>
        ))}
      </div>
      {open && <div className="col g8" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}><strong>Connect {CRMS[open].name}</strong><ConnectForm key={open} k={open} ready={ready[open]} onDone={() => setOpen(null)} /></div>}
    </div>
  );
}

export type ToolsState = {
  slack: { lastError: string | null } | null;
  zapier: { lastError: string | null } | null;
  calendly: { account: string; lastError: string | null } | null;
  calcom: { account: string; lastError: string | null } | null;
  google: { account: string; lastError: string | null; write: boolean } | null;
  outlook: { account: string; lastError: string | null } | null;
  bookingLink: string | null;
  googleReady: boolean;
  msReady: boolean;
};

/** One card: status line, what it does, then either a paste form / sign-in link or Disconnect. */
function ToolCard({ name, letter, on, account, error, what, how, field, onSave, signIn, signInLabel = 'Sign in with Google', svc, children }: {
  name: string; letter: string; on: boolean; account?: string; error?: string | null; what: string; how: string[];
  field?: { label: string; placeholder: string }; onSave?: (v: string) => Promise<{ err?: string }>; signIn?: string | null; signInLabel?: string; svc: 'slack' | 'zapier' | 'calendly' | 'calcom' | 'google' | 'microsoft'; children?: React.ReactNode;
}) {
  const { run } = useShell();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState('');
  return (
    <div className="card pad col g12">
      <div className="row"><Av t={letter} /><div className="col"><strong>{name}</strong>
        <span className="xs" style={on && !error ? { color: 'var(--ok)', fontWeight: 600 } : { color: 'var(--mut)' }}>{on ? (error ? 'Needs attention' : `● Connected${account ? ` · ${account}` : ''}`) : signIn === null ? 'Not set up on this server' : 'Not connected'}</span></div></div>
      <p className="sm mut" style={{ margin: 0, flex: open || (signIn && !on) ? 'none' : 1 }}>{what}</p>
      {on && error && <div className="err">{error}</div>}
      {signIn && !on && <><Steps steps={how} /><span style={{ flex: 1 }} /></>}
      {open && field && onSave && (
        <form className="col g8" onSubmit={async (e) => { e.preventDefault(); const r = await run(() => onSave(v)); if (!r.err) { setOpen(false); setV(''); } }}>
          <Steps steps={how} />
          <label className="lb">{field.label}<input className="inp" value={v} onChange={(e) => setV(e.target.value)} required autoComplete="off" spellCheck={false} placeholder={field.placeholder} /></label>
          <div className="row g8"><button className="btn s p">Check and connect</button><button type="button" className="btn s" onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      )}
      <div className="row g8">
        {(!on || error) && !open && (signIn !== undefined
          ? (signIn ? <a className="btn s p" href={signIn}>{on ? 'Sign in again' : signInLabel}</a> : null)
          : <button className="btn s p" onClick={() => setOpen(true)}>{on ? 'Paste a new one' : 'Connect'}</button>)}
        {on && <button className="btn s" onClick={() => run(() => removeIntegration(svc))}>Disconnect</button>}
      </div>
      {children}
    </div>
  );
}

function BookingLink({ initial }: { initial: string | null }) {
  const { run } = useShell();
  const [v, setV] = useState(initial ?? '');
  return (
    <form className="col g6" onSubmit={(e) => { e.preventDefault(); run(() => saveBookingLink(v)); }}>
      <label className="lb">Booking link for replies<input className="inp" value={v} onChange={(e) => setV(e.target.value)} placeholder="https://calendly.com/you/30min" spellCheck={false} /></label>
      <div className="row g8"><button className="btn s">Save link</button><span className="xs mut">Adds an “Add booking link” button to replies in the inbox.</span></div>
    </form>
  );
}

function Tools({ t }: { t: ToolsState }) {
  return (
    <>
      <ToolCard svc="slack" name="Slack" letter="S" on={!!t.slack} error={t.slack?.lastError}
        what="A message in your channel when someone replies with interest, books a meeting or you win the deal."
        how={['Open api.slack.com/apps and click Create New App → From scratch. Name it “Frithly” and pick your workspace.', 'In the menu, open Incoming Webhooks and switch it on.', 'Click Add New Webhook to Workspace, pick the channel (for example #sales) and click Allow.', 'Copy the webhook link (it starts with https://hooks.slack.com/services/) and paste it below. We’ll send a test message.']}
        field={{ label: 'Webhook link', placeholder: 'https://hooks.slack.com/services/…' }} onSave={(v) => saveHook('slack', v)} />
      <ToolCard svc="zapier" name="Zapier" letter="Z" on={!!t.zapier} error={t.zapier?.lastError}
        what="Sends every reply, meeting, win and loss to a Zap, so you can pass them to any app."
        how={['In Zapier, click + Create → Zaps.', 'For the trigger, choose Webhooks by Zapier, then the event Catch Hook, and click Continue.', 'Copy the webhook URL Zapier shows and paste it below. We’ll send a test event.', 'Back in Zapier, click Test trigger to see the fields, then add the app you want the events to go to.']}
        field={{ label: 'Webhook link', placeholder: 'https://hooks.zapier.com/hooks/catch/…' }} onSave={(v) => saveHook('zapier', v)} />
      <ToolCard svc="calendly" name="Calendly" letter="C" on={!!t.calendly} account={t.calendly?.account} error={t.calendly?.lastError}
        what="When a contact books through your Calendly, the company moves to Meeting and its follow-ups stop."
        how={['In Calendly, open Integrations & apps → API and webhooks.', 'Under Personal access tokens, click Generate new token and name it “Frithly”.', 'Copy the token (Calendly shows it only once) and paste it below.']}
        field={{ label: 'Personal access token', placeholder: 'Paste it here' }} onSave={connectCalendly}>
        <BookingLink initial={t.bookingLink} />
      </ToolCard>
      <ToolCard svc="calcom" name="Cal.com" letter="C" on={!!t.calcom} account={t.calcom?.account} error={t.calcom?.lastError}
        what="When a contact books through your Cal.com page, the meeting shows in Calendar, the company moves to Meeting and its follow-ups stop."
        how={['In Cal.com, open Settings → Developer → API keys.', 'Click New, name it “Frithly”, set it to never expire, and click Save.', 'Copy the key (it starts with cal_live_) and paste it below.']}
        field={{ label: 'API key', placeholder: 'cal_live_…' }} onSave={connectCalcom} />
      <ToolCard svc="google" name="Google Calendar" letter="G" on={!!t.google} account={t.google?.account} error={t.google?.lastError}
        what="Meetings with your contacts show in Calendar, the company moves to Meeting and its follow-ups stop. In the inbox, suggest open times and send an invite with a Meet link. Only meetings with your contacts are kept."
        how={['Click Sign in with Google and choose the account whose calendar you take meetings in.', 'Google asks to let Frithly see and add calendar events, and see when you’re free. Click Continue. Frithly only adds an event when you send an invite.']}
        signIn={t.googleReady ? '/api/calendar/google/start' : null}>
        {t.google && !t.google.write && !t.google.lastError && <div className="row wrap g8 sm"><span className="mut f1">Connected read-only. Sign in again to suggest times and send invites from the inbox.</span><a className="btn s" href="/api/calendar/google/start">Sign in again</a></div>}
      </ToolCard>
      <ToolCard svc="microsoft" name="Outlook Calendar" letter="O" on={!!t.outlook} account={t.outlook?.account} error={t.outlook?.lastError}
        what="The same for Microsoft 365 and Outlook: meetings with your contacts show in Calendar and stop their follow-ups, and invites from the inbox get a Teams link."
        how={['Click Sign in with Microsoft and choose the account whose calendar you take meetings in.', 'Microsoft asks to let Frithly read and write your calendar. Click Accept. Frithly only adds an event when you send an invite.']}
        signIn={t.msReady ? '/api/calendar/microsoft/start' : null} signInLabel="Sign in with Microsoft" />
    </>
  );
}

export function IntegrationsView({ microsoft, crm, ready, tools, flash, error }: { microsoft: boolean; crm: CrmState; ready: Record<string, boolean>; tools: ToolsState; flash?: string; error?: string }) {
  const { toast } = useShell();
  const router = useRouter();
  useEffect(() => { if (flash || error) { toast(flash ?? error!); router.replace('/app/integrations'); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <TopBar title="Integrations" sub="Connect the tools you already use" />
      <div className="content"><div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(300px,100%),1fr))' }}>
        <CrmSection crm={crm} ready={ready} />
        <div className="card pad col g12">
          <div className="row"><Av t="M" /><div className="col"><strong>Microsoft 365 / Outlook</strong><span className="xs mut">{microsoft ? 'Available' : 'Not set up on this server'}</span></div></div>
          <p className="sm mut" style={{ margin: 0, flex: 1 }}>Send from and read replies in an Outlook mailbox.</p>
          <div className="row g8"><a className="btn s p" href="/app/outreach?mailbox=1">Connect a mailbox</a></div>
        </div>
        <Tools t={tools} />
        <div className="card pad col g12">
          <div className="row"><Av t="CSV" s={13} /><div className="col"><strong>CSV export</strong><span className="xs" style={{ color: 'var(--ok)', fontWeight: 600 }}>● Always available</span></div></div>
          <p className="sm mut" style={{ margin: 0, flex: 1 }}>Download companies and people as a spreadsheet.</p>
          <div className="row g8"><a className="btn s" href="/api/export/companies">Export companies</a><a className="btn s" href="/api/export/people">Export people</a></div>
        </div>
      </div></div>
    </>
  );
}
