'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { TopBar, useShell } from '@/components/shell';
import { fmt } from '@/components/ui';
import { tuneReason } from '../actions';

export type Range = '7' | '30' | 'mtd' | 'qtd' | 'custom';
type Level = 'basic' | 'standard' | 'full' | 'team';
type Delta = number | null;
interface Kpi { actioned: number; sent: number; delivered: number; human: number; positive: number; meetings: number; humanRate: number; positiveRate: number; speedHours: number | null; d: { actioned: Delta; humanRate: Delta; positiveRate: Delta; meetings: Delta; speedHours: Delta } | null }
interface Bucket { start: string; first: number; follow: number; replies: number; meetings: number }
interface Reason { key: string; label: string; sent: number; human: number; positive: number; meetings: number; humanRate: number; positiveRate: number; meetingRate: number }
interface StepRow { label: string; sent: number; replies: number; rate: number }
interface Split { sent: number; replies: number; rate: number }
interface Health { id: string; email: string; day: number; cap: number; ramp: number; max: number; used: number; bounce: number | null; sent7: number; optout: number | null; reply: number | null; status: string; dns: { spf: boolean; dkim: boolean; dmarc: boolean } | null; polled: string | null; team: { companies: number; sent: number; human: number; positive: number; meetings: number; humanRate: number } | null }

/* Validated categorical palette (dataviz validator, light surface): one hue per entity, same everywhere on the page. */
const C = { first: '#D97706', follow: '#2563EB', replies: '#0D9488', meetings: '#C026D3' };
const pctS = (n: number | null, d = 1) => (n === null ? '–' : `${n.toFixed(n > 0 && n < 10 ? d : 0)}%`);
const hours = (h: number | null) => (h === null ? '–' : h < 48 ? `${Math.round(h)} h` : `${(h / 24).toFixed(1)} days`);
const ago = (iso: string | null) => { if (!iso) return 'not yet'; const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

function DeltaTag({ v, lowerIsBetter }: { v: Delta; lowerIsBetter?: boolean }) {
  if (v === null || !isFinite(v)) return <span className="xs mut">Nothing in the previous period to compare</span>;
  const good = lowerIsBetter ? v < 0 : v > 0;
  return <span className="xs b" style={{ color: Math.abs(v) < 1 ? 'var(--mut)' : good ? 'var(--ok)' : 'var(--bad)' }}>{v > 0 ? '▲' : v < 0 ? '▼' : '•'} {Math.abs(v).toFixed(0)}% vs previous period</span>;
}

function Locked({ title, text, plan }: { title: string; text: string; plan: string }) {
  return (
    <section className="card pad col g8" aria-label={title}>
      <h2 style={{ fontSize: 17 }}>{title}</h2>
      <p className="sm mut" style={{ margin: 0 }}>{text}</p>
      <Link className="btn s" href="/app/billing" style={{ alignSelf: 'flex-start' }}>Part of {plan}. See plans</Link>
    </section>
  );
}

/** Bars over time, one axis, counts only. */
function Bars({ buckets, series, unit, label }: { buckets: Bucket[]; series: (keyof typeof C)[]; unit: 'day' | 'week'; label: string }) {
  const names: Record<keyof typeof C, string> = { first: 'First emails', follow: 'Follow-ups', replies: 'Human replies', meetings: 'Meetings' };
  const stacked = series.includes('first');
  const total = (b: Bucket) => (stacked ? series.reduce((a, k) => a + b[k], 0) : Math.max(...series.map((k) => b[k])));
  const max = Math.max(1, ...buckets.map(total));
  const fmtD = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const every = Math.ceil(buckets.length / 5);
  return (
    <div className="col g6">
      <div className="row wrap g12 xs mut"><strong className="sm" style={{ color: 'var(--ink)' }}>{label}</strong>
        <span className="row g12 ml">{series.map((k) => <span key={k} className="row g6"><i style={{ width: 10, height: 10, borderRadius: 3, background: C[k] }} />{names[k]}</span>)}</span></div>
      <div role="img" aria-label={`${label} per ${unit}: ${series.map((k) => `${names[k]} ${buckets.reduce((a, b) => a + b[k], 0)} in total`).join(', ')}`}
        className="row" style={{ alignItems: 'flex-end', gap: buckets.length > 20 ? 2 : 6, height: 130, borderBottom: '1px solid var(--line)' }}>
        {buckets.map((b) => (
          <div key={b.start} className="col" title={`${unit === 'week' ? 'Week of ' : ''}${fmtD(b.start)}: ${series.map((k) => `${b[k]} ${names[k].toLowerCase()}`).join(', ')}`}
            style={{ flex: 1, height: '100%', justifyContent: 'flex-end', alignItems: 'center', cursor: 'default' }}>
            {stacked
              ? <div className="col" style={{ width: '100%', maxWidth: 28, gap: 2 }}>{[...series].reverse().map((k) => b[k] ? <div key={k} style={{ height: (b[k] / max) * 126, minHeight: 3, background: C[k], borderRadius: k === series[series.length - 1] ? '4px 4px 0 0' : 0 }} /> : null)}</div>
              : <div className="row" style={{ width: '100%', maxWidth: 32, gap: 2, alignItems: 'flex-end', justifyContent: 'center' }}>{series.map((k) => <div key={k} style={{ flex: 1, height: (b[k] / max) * 126, minHeight: b[k] ? 3 : 0, background: C[k], borderRadius: '4px 4px 0 0' }} />)}</div>}
          </div>
        ))}
      </div>
      <div className="row xs mut" style={{ gap: buckets.length > 20 ? 2 : 6 }}>{buckets.map((b, i) => <span key={b.start} style={{ flex: 1, textAlign: 'center', whiteSpace: 'nowrap', overflow: 'visible' }}>{i % every === 0 ? fmtD(b.start) : ''}</span>)}</div>
    </div>
  );
}

export function AnalyticsView(p: {
  level: Level; range: Range; label: string; from: string; to: string; mailboxes: { id: string; email: string }[] | null; mb: string | null;
  kpi: Kpi; trend: { unit: 'day' | 'week'; buckets: Bucket[] }; funnel: { label: string; n: number }[];
  reasons: { rows: Reason[]; callout: { key: string; label: string; lift: number } | null } | null; reasonTeaser: number | null; tuned: { boosted: string[]; muted: string[] };
  steps: { perStep: StepRow[]; fresh: Split | null; standard: Split | null } | null; assists: { tasks: number; done: number; with: number; withRate: number; without: number; withoutRate: number } | null;
  health: Health[]; refunds: number; quota: { used: number; month: number; monthly: number; monthlyTotal: number; packs: number; swaps: number; swapCap: number }; pending: number;
}) {
  const router = useRouter();
  const { run } = useShell();
  const [custom, setCustom] = useState(p.range === 'custom');
  const [table, setTable] = useState(false);
  const k = p.kpi;
  const go = (q: Record<string, string | null>) => {
    const u = new URLSearchParams({ p: p.range, ...(p.range === 'custom' ? { from: p.from, to: p.to } : {}), ...(p.mb ? { mb: p.mb } : {}) });
    for (const [a, b] of Object.entries(q)) if (b === null) u.delete(a); else u.set(a, b);
    router.push(`/app/analytics?${u}`);
  };
  const empty = k.sent === 0 && p.funnel[0]!.n === 0;
  const top = Math.max(1, p.funnel[0]!.n, p.funnel[1]!.n);
  const B = p.trend.buckets;

  return (
    <>
      <TopBar title="Analytics" sub={p.label} right={
        <div className="row wrap g8">
          <div className="seg" role="group" aria-label="Date range">
            {([['7', '7 days'], ['30', '30 days'], ['mtd', 'This month'], ['qtd', 'Quarter'], ['custom', 'Custom']] as [Range, string][]).map(([r, l]) => (
              <button key={r} className={(r === 'custom' ? custom : p.range === r && !custom) ? 'on' : ''} onClick={() => { if (r === 'custom') setCustom(true); else { setCustom(false); go({ p: r, from: null, to: null }); } }}>{l}</button>
            ))}
          </div>
          {custom && <form className="row g6" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); go({ p: 'custom', from: String(f.get('from')), to: String(f.get('to')) }); }}>
            <label className="sr" htmlFor="af">From</label><input id="af" name="from" type="date" className="inp" defaultValue={p.from} max={p.to} style={{ width: 'auto', padding: '5px 8px' }} required />
            <label className="sr" htmlFor="at">To</label><input id="at" name="to" type="date" className="inp" defaultValue={p.to} style={{ width: 'auto', padding: '5px 8px' }} required />
            <button className="btn s">Apply</button></form>}
          {p.mailboxes && p.mailboxes.length > 1 && <><label className="sr" htmlFor="amb">Sender</label>
            <select id="amb" className="inp" value={p.mb ?? ''} onChange={(e) => go({ mb: e.target.value || null })} style={{ width: 'auto', padding: '5px 8px' }}>
              <option value="">All senders</option>{p.mailboxes.map((m) => <option key={m.id} value={m.id}>{m.email}</option>)}</select></>}
        </div>} />
      <div className="content">
        {empty && <div className="hero sm">Numbers fill in once your first emails go out. Everything here comes from your own sends, replies and deals; opens are never counted.</div>}

        {/* 1. Outcomes */}
        <section className="grid" aria-label="Headline numbers" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(180px,100%),1fr))' }}>
          {([
            ['Companies contacted', fmt(k.actioned), 'Sequences started for a buying reason', k.d?.actioned ?? null, false],
            ['Human reply rate', pctS(k.humanRate), `${fmt(k.human)} replies from ${fmt(k.delivered)} delivered emails; auto-replies and bounces left out`, k.d?.humanRate ?? null, false],
            ['Interested rate', pctS(k.positiveRate), `${fmt(k.positive)} interested or asking to meet`, k.d?.positiveRate ?? null, false],
            ['Meetings', fmt(k.meetings), 'Booked through your calendar or moved to Meeting in Deals', k.d?.meetings ?? null, false],
            ['Signal to first email', hours(k.speedHours), 'Median time from when we found the reason to your first email', k.d?.speedHours ?? null, true],
          ] as [string, string, string, Delta, boolean][]).map(([t, v, sub, d, low]) => (
            <div key={t} className="card pad col g4"><span className="sm mut">{t}</span><strong style={{ font: "800 28px Inter", letterSpacing: '-.02em' }}>{v}</strong>
              <span className="xs mut">{sub}</span>{k.d && <DeltaTag v={d} lowerIsBetter={low} />}</div>
          ))}
        </section>

        {/* 2. Over time and funnel */}
        <div className="row wrap g20" style={{ alignItems: 'stretch' }}>
          <section className="card pad col g16" style={{ flex: '1.5 1 520px', minWidth: 0 }} aria-label="Over time">
            <div className="row"><h2 style={{ fontSize: 17 }}>Over time</h2><button className="btn s ml" onClick={() => setTable(!table)} aria-pressed={table}>{table ? 'Show chart' : 'Show as table'}</button></div>
            {table ? (
              <div style={{ overflowX: 'auto' }}><table className="tbl tight sm" style={{ width: '100%' }}><thead><tr><th style={{ textAlign: 'left' }}>{p.trend.unit === 'day' ? 'Day' : 'Week of'}</th><th>First emails</th><th>Follow-ups</th><th>Human replies</th><th>Meetings</th></tr></thead>
                <tbody>{B.map((b) => <tr key={b.start}><td>{new Date(b.start).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</td><td style={{ textAlign: 'center' }}>{b.first}</td><td style={{ textAlign: 'center' }}>{b.follow}</td><td style={{ textAlign: 'center' }}>{b.replies}</td><td style={{ textAlign: 'center' }}>{b.meetings}</td></tr>)}</tbody></table></div>
            ) : <>
              <Bars buckets={B} series={['first', 'follow']} unit={p.trend.unit} label="Emails sent" />
              <Bars buckets={B} series={['replies', 'meetings']} unit={p.trend.unit} label="Replies and meetings" />
            </>}
          </section>
          <section className="card pad col g8" style={{ flex: '1 1 340px', minWidth: 0 }} aria-label="Signal to meeting">
            <h2 style={{ fontSize: 17 }}>From signal to meeting</h2>
            <span className="xs mut">Companies released to you in this period, and the companies whose emails started in it.</span>
            {p.funnel.map((s, i) => {
              const prevN = i ? p.funnel[i - 1]!.n : null;
              return (
                <div key={s.label} className="col g4" style={{ paddingTop: 6 }}>
                  <div className="row sm"><span>{s.label}</span><strong className="ml">{fmt(s.n)}</strong>{prevN !== null && i > 1 && <span className="xs mut" style={{ width: 54, textAlign: 'right' }}>{prevN ? `${Math.round((s.n / prevN) * 100)}%` : '–'}</span>}{(i <= 1) && <span style={{ width: 54 }} />}</div>
                  <div className="bar" style={{ margin: 0, height: 10 }}><i style={{ width: `${(s.n / top) * 100}%`, background: C.first }} /></div>
                </div>
              );
            })}
          </section>
        </div>

        {/* 3. By why-now reason */}
        {p.reasons ? (
          <section className="card pad col g12" aria-label="By buying reason">
            <div className="row wrap"><h2 style={{ fontSize: 17 }}>By buying reason</h2><span className="xs mut ml">Companies whose emails started in this period</span></div>
            {p.reasons.callout && <div className="hero sm row wrap g8"><span><strong>{p.reasons.callout.label}</strong> got human replies {p.reasons.callout.lift.toFixed(1)}× as often as your other reasons.</span>
              {!p.tuned.boosted.includes(p.reasons.callout.key) && <button className="btn s ml" onClick={() => run(() => tuneReason(p.reasons!.callout!.key, 'boost'))}>Find more of these</button>}</div>}
            {p.reasons.rows.length ? <div style={{ overflowX: 'auto' }}><table className="tbl tight sm" style={{ width: '100%' }}>
              <thead><tr><th style={{ textAlign: 'left' }}>Reason</th><th>Companies</th><th>Human reply</th><th>Interested</th><th>Meetings</th><th>Signal to meeting</th><th /></tr></thead>
              <tbody>{p.reasons.rows.map((r) => {
                const boosted = p.tuned.boosted.includes(r.key), muted = p.tuned.muted.includes(r.key);
                return (
                  <tr key={r.key}><td>{r.label}{boosted && <span className="chip mint xs" style={{ marginLeft: 6 }}>Boosted</span>}{muted && <span className="chip gray xs" style={{ marginLeft: 6 }}>Off</span>}</td>
                    <td style={{ textAlign: 'center' }}>{r.sent}</td><td style={{ textAlign: 'center' }}>{pctS(r.humanRate, 0)}</td><td style={{ textAlign: 'center' }}>{pctS(r.positiveRate, 0)}</td><td style={{ textAlign: 'center' }}>{r.meetings}</td><td style={{ textAlign: 'center' }}>{pctS(r.meetingRate, 0)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{r.key !== 'manual' && (boosted || muted
                      ? <button className="btn s" onClick={() => run(() => tuneReason(r.key, 'reset'))}>Undo</button>
                      : <><button className="btn s" onClick={() => run(() => tuneReason(r.key, 'boost'))}>Boost</button> <button className="btn s" onClick={() => run(() => tuneReason(r.key, 'mute'))}>Mute</button></>)}</td></tr>
                );
              })}</tbody></table></div> : <p className="sm mut" style={{ margin: 0 }}>Fills in once companies found for different reasons have been emailed.</p>}
            {p.reasons.rows.some((r) => r.sent < 5) && <span className="xs mut">Reasons with fewer than 5 companies can swing a lot; wait for more before muting one.</span>}
          </section>
        ) : p.reasonTeaser !== null ? (
          <section className="card pad col g8" aria-label="By buying reason" style={{ position: 'relative', overflow: 'hidden' }}>
            <h2 style={{ fontSize: 17 }}>By buying reason</h2>
            <div aria-hidden style={{ filter: 'blur(5px)', opacity: 0.6, pointerEvents: 'none' }} className="col g6">
              {['Raised funding', 'New leader', 'Hiring a role you serve'].map((l, i) => <div key={l} className="row sm"><span>{l}</span><div className="bar f1" style={{ margin: '0 12px', height: 8 }}><i style={{ width: `${70 - i * 20}%` }} /></div><span>{12 - i * 3}%</span></div>)}
            </div>
            <p className="sm" style={{ margin: 0 }}>See which reasons ({p.reasonTeaser || 'each of yours'}) turn into replies and meetings, and boost or mute them in one click. The bars above are a placeholder, not your data.</p>
            <Link className="btn s" href="/app/billing" style={{ alignSelf: 'flex-start' }}>Part of Pro. See plans</Link>
          </section>
        ) : <Locked title="By buying reason" text="See which reasons turn into replies and meetings, and boost or mute them in one click." plan="Pro and Scale" />}

        {/* 4. Steps and fresh news */}
        {p.steps && p.assists ? (
          <div className="row wrap g20" style={{ alignItems: 'stretch' }}>
            <section className="card pad col g12" style={{ flex: '1.5 1 480px', minWidth: 0 }} aria-label="By email">
              <h2 style={{ fontSize: 17 }}>Which email gets the reply</h2>
              {p.steps.perStep.length ? p.steps.perStep.map((s) => {
                const max = Math.max(1, ...p.steps!.perStep.map((x) => x.rate));
                return (
                  <div key={s.label} style={{ display: 'grid', gridTemplateColumns: '110px minmax(0,1fr) 120px', gap: 10, alignItems: 'center' }} className="sm" title={`${s.replies} replies from ${s.sent} sent`}>
                    <span>{s.label}</span><div className="bar" style={{ margin: 0, height: 10 }}><i style={{ width: `${(s.rate / max) * 100}%`, background: C.replies }} /></div><span style={{ textAlign: 'right' }}><strong>{pctS(s.rate)}</strong> <span className="xs mut">{s.replies} of {s.sent}</span></span>
                  </div>
                );
              }) : <p className="sm mut" style={{ margin: 0 }}>Fills in once emails go out.</p>}
              {p.steps.fresh && p.steps.standard ? (
                <div className="col g6" style={{ borderTop: '1px solid var(--line2)', paddingTop: 10 }}>
                  <strong className="sm">Follow-ups written around fresh news</strong>
                  <span className="xs mut">Before each follow-up we look at the company again. When something new turned up, the follow-up was written around it.</span>
                  {([['With fresh news', p.steps.fresh], ['Standard follow-up', p.steps.standard]] as [string, Split][]).map(([l, s]) => (
                    <div key={l} className="row sm"><span style={{ width: 160 }}>{l}</span><strong>{s.sent ? pctS(s.rate) : '–'}</strong><span className="xs mut" style={{ marginLeft: 8 }}>{s.replies} replies from {s.sent} sent</span></div>
                  ))}
                  {p.steps.fresh.sent < 10 && <span className="xs mut">Under 10 fresh-news follow-ups so far, so treat the difference as early.</span>}
                </div>
              ) : <span className="xs mut" style={{ borderTop: '1px solid var(--line2)', paddingTop: 10 }}>Fresh-news follow-ups against standard ones is part of Pro and Scale.</span>}
            </section>
            <section className="card pad col g8" style={{ flex: '1 1 300px', minWidth: 0 }} aria-label="LinkedIn and calls">
              <h2 style={{ fontSize: 17 }}>LinkedIn and calls</h2>
              {p.assists.tasks ? <>
                <span className="sm">{p.assists.done} of {p.assists.tasks} tasks done</span>
                <div className="row sm"><span className="f1">Reply rate with a LinkedIn or call task done</span><strong>{p.assists.with ? pctS(p.assists.withRate) : '–'}</strong></div>
                <div className="row sm"><span className="f1">Without</span><strong>{p.assists.without ? pctS(p.assists.withoutRate) : '–'}</strong></div>
                <span className="xs mut">Per company emailed in this period ({p.assists.with} with, {p.assists.without} without).</span>
              </> : <p className="sm mut" style={{ margin: 0 }}>No LinkedIn or call steps for companies emailed in this period. Add one to your sequence in Outreach to see whether it lifts replies.</p>}
            </section>
          </div>
        ) : <Locked title="Which email gets the reply" text="Reply share for the first email and each follow-up, and how follow-ups written around fresh news compare." plan="Starter and up" />}

        {/* 5. Mailboxes and quota */}
        <div className="row wrap g20" style={{ alignItems: 'stretch' }}>
          <section className="card pad col g12" style={{ flex: '1.5 1 520px', minWidth: 0 }} aria-label="Mailbox health">
            <div className="row"><h2 style={{ fontSize: 17 }}>Mailbox health</h2><Link className="btn s ml" href="/app/outreach">Manage mailboxes</Link></div>
            {p.health.length ? <div style={{ overflowX: 'auto' }}><table className="tbl tight sm" style={{ width: '100%' }}>
              <thead><tr><th style={{ textAlign: 'left' }}>Mailbox</th><th>Warm-up</th><th>Sent today</th><th title="Last 7 days. Pauses itself above 5%.">Bounced</th><th title="Last 30 days">Opted out</th><th title="Last 30 days, human replies">Replied</th><th>Status</th></tr></thead>
              <tbody>{p.health.map((m) => (
                <tr key={m.id}>
                  <td><span className="ell" style={{ display: 'block', maxWidth: 220 }}>{m.email}</span><span className="xs mut">Replies checked {ago(m.polled)}{m.dns ? ` · ${(['spf', 'dkim', 'dmarc'] as const).filter((x) => !m.dns![x]).map((x) => x.toUpperCase()).join(', ') || 'SPF, DKIM, DMARC set'}${(['spf', 'dkim', 'dmarc'] as const).some((x) => !m.dns![x]) ? ' missing' : ''}` : ''}</span></td>
                  <td style={{ textAlign: 'center' }}>{m.ramp >= m.max ? 'Done' : `Day ${m.day} of 21`}</td>
                  <td style={{ textAlign: 'center' }}>{m.used} / {m.cap}</td>
                  <td style={{ textAlign: 'center', color: m.bounce !== null && m.bounce > 3 ? 'var(--bad)' : undefined }}>{m.sent7 < 20 ? <span className="mut" title="Too few emails this week to judge">{pctS(m.bounce)}</span> : pctS(m.bounce)}</td>
                  <td style={{ textAlign: 'center' }}>{pctS(m.optout)}</td>
                  <td style={{ textAlign: 'center' }}>{pctS(m.reply)}</td>
                  <td style={{ textAlign: 'center' }}><span className={`chip ${m.status === 'Active' ? 'mint' : m.status === 'Paused' ? 'gray' : 'pea'}`}>{m.status}</span></td>
                </tr>
              ))}</tbody></table></div> : <div className="empty">No mailbox yet. <Link href="/app/outreach">Connect one</Link>.</div>}
            <span className="xs mut">A mailbox pauses itself if more than 5% of the last week’s emails bounce. {p.refunds ? `${p.refunds} lookup credit${p.refunds === 1 ? ' was' : 's were'} returned in this period for addresses that bounced.` : 'Credits for addresses that bounce are returned automatically.'}</span>
          </section>
          <section className="card pad col g12" style={{ flex: '1 1 300px', minWidth: 0 }} aria-label="This month’s allowance">
            <h2 style={{ fontSize: 17 }}>This month’s allowance</h2>
            {([
              ['Companies', p.quota.used, p.quota.month, `${fmt(p.quota.used)} of ${fmt(p.quota.month)}`],
              ['Lookup credits left (monthly)', p.quota.monthly, p.quota.monthlyTotal, `${fmt(p.quota.monthly)} of ${fmt(p.quota.monthlyTotal)}`],
              ['Not-a-fit swaps used', p.quota.swaps, p.quota.swapCap, `${fmt(Math.min(p.quota.swaps, p.quota.swapCap))} of ${fmt(p.quota.swapCap)}`],
            ] as [string, number, number, string][]).map(([l, a, b, t]) => (
              <div key={l} className="col g4"><div className="row sm"><span>{l}</span><strong className="ml">{t}</strong></div><div className="bar" style={{ margin: 0 }}><i style={{ width: `${b ? Math.min(100, (a / b) * 100) : 0}%` }} /></div></div>
            ))}
            <div className="row sm"><span>Credit packs</span><strong className="ml">{fmt(p.quota.packs)} left</strong></div>
            <span className="xs mut">Monthly credits are used first and reset on the 1st. Pack credits never expire.</span>
          </section>
        </div>

        {/* 6. Team */}
        {p.level === 'team' ? (
          <section className="card pad col g12" aria-label="By sender">
            <div className="row wrap"><h2 style={{ fontSize: 17 }}>By sender</h2><span className="sm mut ml">{p.pending} {p.pending === 1 ? 'email' : 'emails'} waiting for approval</span></div>
            <span className="xs mut">One row per sending mailbox: use one mailbox per teammate or per client to compare them.</span>
            <div style={{ overflowX: 'auto' }}><table className="tbl tight sm" style={{ width: '100%' }}>
              <thead><tr><th style={{ textAlign: 'left' }}>Sender</th><th>Companies</th><th>Emails</th><th>Human reply</th><th>Interested</th><th>Meetings</th></tr></thead>
              <tbody>{p.health.map((m) => <tr key={m.id}><td>{m.email}</td><td style={{ textAlign: 'center' }}>{m.team?.companies ?? 0}</td><td style={{ textAlign: 'center' }}>{m.team?.sent ?? 0}</td><td style={{ textAlign: 'center' }}>{m.team ? pctS(m.team.humanRate, 0) : '–'}</td><td style={{ textAlign: 'center' }}>{m.team?.positive ?? 0}</td><td style={{ textAlign: 'center' }}>{m.team?.meetings ?? 0}</td></tr>)}</tbody>
            </table></div>
          </section>
        ) : <Locked title="By sender" text={p.level === 'full' ? 'You can already filter everything by sender above. Scale adds a side-by-side table of every sender, with the approval backlog.' : 'Compare senders side by side: emails, replies, meetings and the approval backlog.'} plan="Scale" />}
      </div>
    </>
  );
}
