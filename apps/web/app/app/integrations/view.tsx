'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CRMS, type CrmProvider } from '@frithly/core/crm';
import { TopBar, useShell } from '@/components/shell';
import { connectCrm, disconnectCrm } from '../actions';

type CrmState = { provider: CrmProvider; account: string; connectedAt: string; lastSyncAt: string | null; lastError: string | null; paused: boolean } | null;

const ORDER = Object.keys(CRMS) as CrmProvider[];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'not yet');
const Av = ({ t, s = 16 }: { t: string; s?: number }) => <span className="av gray" style={{ width: 40, height: 40, fontSize: s, flex: 'none' }}>{t}</span>;

/** The form for one CRM: paste fields, or a sign-in button (Dynamics also asks for its address first). */
function ConnectForm({ k, ready, onDone }: { k: CrmProvider; ready: boolean; onDone: () => void }) {
  const { run } = useShell();
  const info = CRMS[k];
  const [v, setV] = useState<Record<string, string>>({});
  const inputs = info.fields.map((f) => (
    <label key={f.key} className="lb">{f.label}
      <input className="inp" name={f.key} value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} required autoComplete="off" spellCheck={false} placeholder={f.placeholder} type={f.key === 'email' ? 'email' : 'text'} />
    </label>
  ));
  if (info.kind === 'oauth') {
    if (!ready) return <p className="xs mut" style={{ margin: 0 }}>Sign-in with {info.name} isn’t set up on this server yet.</p>;
    return (
      <form className="col g8" method="get" action={`/api/crm/${k}/start`}>
        <p className="xs mut" style={{ margin: 0 }}>{info.how}</p>
        {inputs}
        <div className="row g8"><button className="btn s p">Sign in with {k === 'dynamics' ? 'Microsoft' : info.name}</button><button type="button" className="btn s" onClick={onDone}>Cancel</button></div>
      </form>
    );
  }
  return (
    <form className="col g8" onSubmit={async (e) => { e.preventDefault(); const r = await run(() => connectCrm(k, v)); if (!r.err) onDone(); }}>
      <p className="xs mut" style={{ margin: 0 }}>{info.how}</p>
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
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(140px,1fr))', gap: 8 }}>
        {ORDER.map((k) => (
          <button key={k} className={`btn${open === k ? ' p' : ''}`} style={{ justifyContent: 'flex-start', height: 44 }} aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>{CRMS[k].name}</button>
        ))}
      </div>
      {open && <div className="col g8" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}><strong>Connect {CRMS[open].name}</strong><ConnectForm key={open} k={open} ready={ready[open]} onDone={() => setOpen(null)} /></div>}
    </div>
  );
}

const INTS: [string, string][] = [
  ['Google Calendar', 'Book meetings from replies with your real availability.'], ['Slack', 'Get interested replies in a channel.'], ['Zapier', 'Send Frithly events to other apps.'],
];

export function IntegrationsView({ microsoft, crm, ready, flash, error }: { microsoft: boolean; crm: CrmState; ready: Record<string, boolean>; flash?: string; error?: string }) {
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
        {INTS.map(([n, d]) => (
          <div key={n} className="card pad col g12">
            <div className="row"><Av t={n[0]} /><div className="col"><strong>{n}</strong><span className="xs mut">Coming soon</span></div></div>
            <p className="sm mut" style={{ margin: 0, flex: 1 }}>{d}</p>
            <div className="row g8"><button className="btn s" disabled>Coming soon</button></div>
          </div>
        ))}
        <div className="card pad col g12">
          <div className="row"><Av t="CSV" s={13} /><div className="col"><strong>CSV export</strong><span className="xs" style={{ color: 'var(--ok)', fontWeight: 600 }}>● Always available</span></div></div>
          <p className="sm mut" style={{ margin: 0, flex: 1 }}>Download companies and people as a spreadsheet.</p>
          <div className="row g8"><a className="btn s" href="/api/export/companies">Export companies</a><a className="btn s" href="/api/export/people">Export people</a></div>
        </div>
      </div></div>
    </>
  );
}
