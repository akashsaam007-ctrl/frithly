'use client';
import { useState } from 'react';
import { TopBar, useShell } from '@/components/shell';
import { connectCrm, disconnectCrm } from '../actions';

type CrmState = { provider: 'hubspot' | 'pipedrive'; account: string; connectedAt: string; lastSyncAt: string | null; lastError: string | null; paused: boolean } | null;

const CRMS = {
  hubspot: { name: 'HubSpot', how: 'In HubSpot: Settings → Integrations → Private apps → Create a private app. Under Scopes, tick CRM companies, contacts and deals (read and write) and deals schemas (read). Create it, then copy the access token.' },
  pipedrive: { name: 'Pipedrive', how: 'In Pipedrive: click your profile picture → Personal preferences → API, then copy your personal API token.' },
} as const;

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'not yet');

function CrmCard({ k, crm }: { k: 'hubspot' | 'pipedrive'; crm: CrmState }) {
  const { run } = useShell();
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState('');
  const mine = crm?.provider === k;
  const other = crm && !mine;
  return (
    <div className="card pad col g12">
      <div className="row"><span className="av gray" style={{ width: 40, height: 40, fontSize: 16 }}>{CRMS[k].name[0]}</span><div className="col"><strong>{CRMS[k].name}</strong>
        <span className="xs" style={mine && !crm.paused ? { color: 'var(--ok)', fontWeight: 600 } : { color: 'var(--mut)' }}>{mine ? (crm.paused ? 'Paused' : `● Connected · ${crm.account}`) : 'Not connected'}</span></div></div>
      <p className="sm mut" style={{ margin: 0, flex: 1 }}>When a company replies, its company, person and a deal appear in {CRMS[k].name}, with the emails as notes. Stages follow as it moves to meeting, won or lost. One way: nothing in {CRMS[k].name} is changed or deleted.</p>
      {mine && <p className="xs mut" style={{ margin: 0 }}>Last synced {when(crm.lastSyncAt)}</p>}
      {mine && crm.lastError && <div className="err">{crm.lastError}</div>}
      {open && !mine && <form className="col g8" onSubmit={async (e) => { e.preventDefault(); const r = await run(() => connectCrm(k, token)); if (!r.err) { setOpen(false); setToken(''); } }}>
        <p className="xs mut" style={{ margin: 0 }}>{CRMS[k].how}</p>
        <label className="lb">Access token<input className="inp" value={token} onChange={(e) => setToken(e.target.value)} required autoComplete="off" spellCheck={false} placeholder="Paste the token" /></label>
        <div className="row g8"><button className="btn s p">Check and connect</button><button type="button" className="btn s" onClick={() => setOpen(false)}>Cancel</button></div>
      </form>}
      <div className="row g8">
        {mine
          ? <>{crm.paused && <button className="btn s p" onClick={() => setOpen(true)}>Reconnect</button>}<button className="btn s" onClick={() => run(() => disconnectCrm())}>Disconnect</button></>
          : !open && <button className="btn s p" disabled={!!other} onClick={() => setOpen(true)}>Connect</button>}
        {other && <span className="xs mut">Disconnect {CRMS[crm.provider].name} first.</span>}
      </div>
      {mine && crm.paused && open && <form className="col g8" onSubmit={async (e) => { e.preventDefault(); await run(() => disconnectCrm()); const r = await run(() => connectCrm(k, token)); if (!r.err) { setOpen(false); setToken(''); } }}>
        <label className="lb">New access token<input className="inp" value={token} onChange={(e) => setToken(e.target.value)} required autoComplete="off" spellCheck={false} /></label>
        <button className="btn s p" style={{ alignSelf: 'flex-start' }}>Check and reconnect</button>
      </form>}
    </div>
  );
}

const INTS: [string, string][] = [
  ['Salesforce', 'Sync accounts, contacts and activity.'],
  ['Google Calendar', 'Book meetings from replies with your real availability.'], ['Slack', 'Get interested replies in a channel.'], ['Zapier', 'Send Frithly events to other apps.'],
];
export function IntegrationsView({ microsoft, crm }: { microsoft: boolean; crm: CrmState }) {
  return (
    <>
      <TopBar title="Integrations" sub="Connect the tools you already use" />
      <div className="content"><div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(300px,100%),1fr))' }}>
        <div className="card pad col g12">
          <div className="row"><span className="av gray" style={{ width: 40, height: 40, fontSize: 16 }}>M</span><div className="col"><strong>Microsoft 365 / Outlook</strong><span className="xs mut">{microsoft ? 'Available' : 'Not set up on this server'}</span></div></div>
          <p className="sm mut" style={{ margin: 0, flex: 1 }}>Send from and read replies in an Outlook mailbox.</p>
          <div className="row g8"><a className="btn s p" href="/app/outreach?mailbox=1">Connect a mailbox</a></div>
        </div>
        <CrmCard k="hubspot" crm={crm} />
        <CrmCard k="pipedrive" crm={crm} />
        {INTS.map(([n, d]) => (
          <div key={n} className="card pad col g12">
            <div className="row"><span className="av gray" style={{ width: 40, height: 40, fontSize: 16 }}>{n[0]}</span><div className="col"><strong>{n}</strong><span className="xs mut">Coming soon</span></div></div>
            <p className="sm mut" style={{ margin: 0, flex: 1 }}>{d}</p>
            <div className="row g8"><button className="btn s" disabled>Coming soon</button></div>
          </div>
        ))}
        <div className="card pad col g12">
          <div className="row"><span className="av gray" style={{ width: 40, height: 40, fontSize: 13 }}>CSV</span><div className="col"><strong>CSV export</strong><span className="xs" style={{ color: 'var(--ok)', fontWeight: 600 }}>● Always available</span></div></div>
          <p className="sm mut" style={{ margin: 0, flex: 1 }}>Download companies and people as a spreadsheet.</p>
          <div className="row g8"><a className="btn s" href="/api/export/companies">Export companies</a><a className="btn s" href="/api/export/people">Export people</a></div>
        </div>
      </div></div>
    </>
  );
}
