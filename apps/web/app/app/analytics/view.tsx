'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { TopBar, useShell } from '@/components/shell';
import { fmt } from '@/components/ui';
import { Ico } from '@/components/icons';
import { tuneReason } from '../actions';

export type Range = '7' | '30' | 'mtd' | 'qtd' | 'custom';
type Level = 'basic' | 'standard' | 'full' | 'team';
type Delta = number | null;
interface Kpi { actioned: number; sent: number; delivered: number; human: number; positive: number; meetings: number; humanRate: number; positiveRate: number; speedHours: number | null; d: { actioned: Delta; humanRate: Delta; positiveRate: Delta; meetings: Delta; speedHours: Delta } | null }
interface Bucket { start: string; end: string; first: number; follow: number; replies: number; meetings: number }
interface Step { label: string; n: number }
interface Reason { key: string; label: string; sent: number; human: number; positive: number; meetings: number; humanRate: number; positiveRate: number; meetingRate: number }
interface StepRow { label: string; sent: number; replies: number; rate: number }
interface Split { sent: number; replies: number; rate: number }
interface Health { id: string; email: string; day: number; cap: number; ramp: number; max: number; used: number; bounce: number | null; sent7: number; optout: number | null; reply: number | null; status: string; dns: { spf: boolean; dkim: boolean; dmarc: boolean } | null; polled: string | null; team: { companies: number; sent: number; human: number; positive: number; meetings: number; humanRate: number } | null }

/* Chart colours, validated (dataviz checks, light surface): two steps of the brand amber for the one stacked chart; everything else is ink. */
const C = { first: '#92400E', follow: '#F59E0B' };
const INK = '#374151';
const pctS = (n: number | null, d = 1) => (n === null ? '–' : `${n.toFixed(n > 0 && n < 10 ? d : 0)}%`);
const hours = (h: number | null) => (h === null ? '–' : h < 48 ? `${Math.round(h)} h` : `${(h / 24).toFixed(1)} days`);
const ago = (iso: string | null) => { if (!iso) return 'not yet'; const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const dd = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function DeltaTag({ v, lowerIsBetter }: { v: Delta; lowerIsBetter?: boolean }) {
  if (v === null || !isFinite(v)) return <span className="an-delta mut">No earlier figure</span>;
  const flat = Math.abs(v) < 1, good = lowerIsBetter ? v < 0 : v > 0;
  return (
    <span className="an-delta" style={{ color: flat ? 'var(--mut)' : good ? 'var(--ok)' : 'var(--bad)' }}>
      {!flat && <Ico k={v > 0 ? 'up' : 'dn'} s={12} />}{flat ? 'Same as before' : `${Math.abs(v).toFixed(0)}% vs prior period`}
    </span>
  );
}

function Locked({ title, text, plan }: { title: string; text: string; plan: string }) {
  return (
    <section className="card an-locked" aria-label={title}>
      <span className="an-lockic"><Ico k="lock" s={16} /></span>
      <div className="col g4 f1"><h2 className="an-h">{title}</h2><p className="sm mut" style={{ margin: 0 }}>{text}</p></div>
      <Link className="btn s" href="/app/billing">See {plan}</Link>
    </section>
  );
}

/** How many emails one dot stands for, so the tallest column stays under `cap` dots. Always a round number. */
const unitFor = (max: number, cap: number) => { const raw = Math.max(1, Math.ceil(max / cap)); return [1, 2, 5, 10, 20, 25, 50, 100, 250, 500].find((u) => u >= raw) ?? raw; };
const dotsFor = (n: number, unit: number) => (n <= 0 ? 0 : Math.max(1, Math.round(n / unit)));

const short = (iso: string, unit: 'day' | 'stretch') => new Date(iso).toLocaleDateString('en-GB', unit === 'day' ? { weekday: 'short', day: 'numeric', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' });
const span = (b: Bucket) => { const e = new Date(new Date(b.end).getTime() - 86_400_000).toISOString(); return b.start.slice(0, 10) === e.slice(0, 10) ? dd(b.start) : `${dd(b.start)} to ${dd(e)}`; };
const ENOUGH = 10; // emails in a stretch before its reply rate is worth reading

/**
 * Reply rate over the period as one line, with the counts behind each point in rows underneath.
 * The question it answers: are more of my emails getting replies, and how much did I send to get them?
 */
function Trend({ buckets, unit }: { buckets: Bucket[]; unit: 'day' | 'stretch' }) {
  const pts = buckets.map((b) => { const sent = b.first + b.follow; return { b, sent, rate: sent ? (b.replies / sent) * 100 : null, ok: sent >= ENOUGH }; });
  const solid = pts.filter((x) => x.ok && x.rate !== null);
  const top = Math.max(5, ...pts.map((x) => x.rate ?? 0)) * 1.25;
  const best = solid.length >= 2 ? solid.reduce((a, b) => (b.rate! > a.rate! ? b : a)) : null;
  const first = solid[0], last = solid[solid.length - 1];
  const n = buckets.length;
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const y = (r: number) => 100 - (r / top) * 100;
  const line = pts.map((q, i) => (q.rate === null ? null : `${x(i)},${y(q.rate)}`)).filter(Boolean).join(' ');
  const cols = { gridTemplateColumns: `var(--an-lab) repeat(${n}, minmax(0,1fr))` };
  const total = (k: 'first' | 'follow' | 'replies' | 'meetings') => buckets.reduce((a, b) => a + b[k], 0);
  return (
    <div className="col g12">
      <p className="an-say">
        {best ? <>Best stretch: <b>{span(best.b)}</b>, {pctS(best.rate)} of {best.sent} emails got a human reply.</> : 'Reply rates show once a stretch has at least 10 emails.'}
        {first && last && first !== last && Math.abs(last.rate! - first.rate!) >= 1 ? <> Reply rate went from {pctS(first.rate)} to <b>{pctS(last.rate)}</b>.</> : null}
      </p>
      <div className="an-tg" style={cols} role="img" aria-label={`Reply rate by ${unit === 'day' ? 'day' : 'stretch'}: ${pts.map((q) => `${span(q.b)} ${q.rate === null ? 'no emails' : pctS(q.rate)}`).join('; ')}`}>
        <span className="an-tl">Reply rate</span>
        <div className="an-plot2" style={{ gridColumn: `2 / span ${n}` }}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden><polyline points={line} fill="none" stroke="#374151" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" /></svg>
          {pts.map((q, i) => q.rate === null ? null : (
            <span key={q.b.start} className={`an-pt${q === best ? ' best' : ''}${q.ok ? '' : ' thin'}`} style={{ left: `${x(i)}%`, top: `${y(q.rate)}%` }}
              title={`${span(q.b)}: ${q.b.replies} human replies from ${q.sent} emails${q.ok ? '' : ' (too few emails to judge)'}`}>
              <i /><em>{pctS(q.rate, 0)}</em>
            </span>
          ))}
        </div>
      </div>
      <div className="an-tg an-trows an-num" style={cols}>
        <span className="an-tl" />{pts.map((q) => <span key={q.b.start} className="an-th">{short(q.b.start, unit)}</span>)}
        <span className="an-tl">Emails</span>{pts.map((q) => <span key={q.b.start} title={`${q.b.first} first emails, ${q.b.follow} follow-ups`}>{q.sent}</span>)}
        <span className="an-tl">Replies</span>{pts.map((q) => <span key={q.b.start}>{q.b.replies || <i className="z">0</i>}</span>)}
        <span className="an-tl">Meetings</span>{pts.map((q) => <span key={q.b.start} className={q.b.meetings ? 'b' : ''}>{q.b.meetings || <i className="z">0</i>}</span>)}
      </div>
      <span className="xs mut">{total('first')} first emails and {total('follow')} follow-ups in this period. A light point had under 10 emails, so read it loosely.</span>
    </div>
  );
}

const FLOW_WORDS = ['', '', 'delivered', 'got a human reply', 'were interested', 'booked a meeting'];
const FLOW_LOST = ['', '', 'bounced', 'no reply yet', 'not interested or later', 'not booked yet'];

/** Each stage as a number you can read, and between stages what share went on, how many stopped, and the change from the period before. */
function Flow({ F, prev, worst }: { F: Step[]; prev: Step[] | null; worst: number | null }) {
  return (
    <ol className="an-flow2">
      {F.map((s, i) => {
        const from = i >= 2 ? F[i - 1]!.n : null;
        const rate = from ? (s.n / from) * 100 : null;
        const pf = prev && i >= 2 ? prev[i - 1]!.n : 0;
        const prate = prev && pf ? (prev[i]!.n / pf) * 100 : null;
        const diff = rate !== null && prate !== null ? rate - prate : null;
        return (
          <li key={s.label} className={worst === i ? 'hot' : ''}>
            {i >= 2 && (
              <div className="an-link2">
                <span className="an-rail" aria-hidden />
                <span className="sm">{rate === null ? 'None to measure yet' : <><b>{Math.round(rate)}%</b> {FLOW_WORDS[i]}{from! - s.n > 0 ? <span className="mut"> · {from! - s.n} {FLOW_LOST[i]}</span> : null}</>}
                  {diff !== null && Math.abs(diff) >= 1 && <span className="an-pts" style={{ color: diff > 0 ? 'var(--ok)' : 'var(--bad)' }}> <Ico k={diff > 0 ? 'up' : 'dn'} s={11} />{Math.abs(Math.round(diff))} pts</span>}
                </span>
              </div>
            )}
            {i === 1 && <div className="an-link2 plain"><span className="an-rail" aria-hidden /><span className="xs mut">Of these, approved and emailed in this period</span></div>}
            <div className="an-stage"><strong className="an-num">{fmt(s.n)}</strong><span>{s.label}</span></div>
          </li>
        );
      })}
    </ol>
  );
}

/** Sent emails as dots, the ones that got the reply filled in. */
function DotStrip({ sent, hit, per }: { sent: number; hit: number; per: number }) {
  const n = dotsFor(sent, per), h = Math.min(n, dotsFor(hit, per));
  return <span className="an-strip-dots" aria-hidden>{Array.from({ length: n }, (_, i) => <i key={i} className={i < h ? 'on' : ''} />)}</span>;
}

export function AnalyticsView(p: {
  level: Level; range: Range; label: string; from: string; to: string; mailboxes: { id: string; email: string }[] | null; mb: string | null;
  kpi: Kpi; trend: { unit: 'day' | 'stretch'; buckets: Bucket[] }; funnel: Step[]; funnelPrev: Step[] | null;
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
  const F = p.funnel;
  // The step that loses the most companies (from Delivered on, where the cohort is the same): the one worth working on.
  const drops = F.map((s, i) => (i >= 3 && F[i - 1]!.n ? { i, keep: s.n / F[i - 1]!.n } : null)).filter((x): x is { i: number; keep: number } => !!x);
  const worst = drops.length && F[2]!.n >= 10 ? drops.reduce((a, b) => (b.keep < a.keep ? b : a)) : null;
  const ratesMax = Math.max(1, ...(p.reasons?.rows ?? []).map((r) => r.humanRate));
  const stepPer = unitFor(Math.max(1, ...(p.steps?.perStep ?? []).map((x) => x.sent)), 60);
  const fresh = p.steps?.fresh, std = p.steps?.standard;
  const freshLift = fresh && std && fresh.sent >= 10 && std.sent >= 10 && std.rate > 0 ? fresh.rate / std.rate : null;

  return (
    <>
      <TopBar title="Analytics" sub={p.label} right={
        <div className="row wrap g8 an-ctl">
          <label className="sr" htmlFor="arng">Date range</label>
          <select id="arng" className="inp an-only-m" value={custom ? 'custom' : p.range} onChange={(e) => { const r = e.target.value as Range; if (r === 'custom') setCustom(true); else { setCustom(false); go({ p: r, from: null, to: null }); } }}>
            {([['7', '7 days'], ['30', '30 days'], ['mtd', 'This month'], ['qtd', 'Quarter'], ['custom', 'Custom']] as [Range, string][]).map(([r, l]) => <option key={r} value={r}>{l}</option>)}
          </select>
          <div className="seg an-only-d" role="group" aria-label="Date range">
            {([['7', '7 days'], ['30', '30 days'], ['mtd', 'This month'], ['qtd', 'Quarter'], ['custom', 'Custom']] as [Range, string][]).map(([r, l]) => (
              <button key={r} aria-pressed={r === 'custom' ? custom : p.range === r && !custom} className={(r === 'custom' ? custom : p.range === r && !custom) ? 'on' : ''} onClick={() => { if (r === 'custom') setCustom(true); else { setCustom(false); go({ p: r, from: null, to: null }); } }}>{l}</button>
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
      <div className="content an">
        {empty
          ? <div className="hero sm">Numbers fill in once your first emails go out. Everything here comes from your own sends, replies and deals; opens are never counted.</div>
          : <p className="an-lede">{p.label}: <b>{fmt(k.actioned)}</b> {k.actioned === 1 ? 'company' : 'companies'} contacted, <b>{fmt(k.human)}</b> human {k.human === 1 ? 'reply' : 'replies'} and <b>{fmt(k.meetings)}</b> {k.meetings === 1 ? 'meeting' : 'meetings'}{p.mb ? ' from this sender' : ''}.</p>}

        {/* Outcomes, one strip */}
        <section className="card an-strip" aria-label="Headline numbers">
          {([
            ['Companies contacted', fmt(k.actioned), 'Sequences started for a buying reason', k.d?.actioned ?? null, false],
            ['Human reply rate', pctS(k.humanRate), `${fmt(k.human)} of ${fmt(k.delivered)} delivered emails. Auto-replies and bounces left out.`, k.d?.humanRate ?? null, false],
            ['Interested', pctS(k.positiveRate), `${fmt(k.positive)} interested or asking to meet`, k.d?.positiveRate ?? null, false],
            ['Meetings', fmt(k.meetings), 'Booked on your calendar or moved to Meeting in Deals', k.d?.meetings ?? null, false],
            ['Signal to first email', hours(k.speedHours), 'Median, from finding the reason to your first email', k.d?.speedHours ?? null, true],
          ] as [string, string, string, Delta, boolean][]).map(([t, v, sub, d, low]) => (
            <div key={t} className="an-kpi">
              <span className="an-kl">{t}</span>
              <strong className="an-kv">{v}</strong>
              {k.d && <DeltaTag v={d} lowerIsBetter={low} />}
              <span className="an-ks">{sub}</span>
            </div>
          ))}
        </section>

        <div className="an-row">
          <section className="card pad col g16 an-wide" aria-label="Over time">
            <div className="row wrap g12">
              <h2 className="an-h">Over time</h2>
              <button className="btn s ml" onClick={() => setTable(!table)} aria-pressed={table}>{table ? 'Show chart' : 'Show as table'}</button>
            </div>
            {table ? (
              <div className="an-scroll"><table className="tbl tight sm an-num"><thead><tr><th>{p.trend.unit === 'day' ? 'Day' : 'Dates'}</th><th>First emails</th><th>Follow-ups</th><th>Human replies</th><th>Meetings</th></tr></thead>
                <tbody>{p.trend.buckets.map((b) => <tr key={b.start}><td>{span(b)}</td><td>{b.first}</td><td>{b.follow}</td><td>{b.replies}</td><td>{b.meetings}</td></tr>)}</tbody></table></div>
            ) : <Trend buckets={p.trend.buckets} unit={p.trend.unit} />}
          </section>

          <section className="card pad col g12 an-side" aria-label="From signal to meeting">
            <h2 className="an-h">From signal to meeting</h2>
            {worst
              ? <p className="an-note">Most companies drop between <b>{F[worst.i - 1]!.label.toLowerCase()}</b> and <b>{F[worst.i]!.label.toLowerCase()}</b>: {Math.round(worst.keep * 100)}% make it through.</p>
              : <p className="xs mut" style={{ margin: 0 }}>Released to you in this period, then the companies whose emails started in it.</p>}
            <Flow F={F} prev={p.funnelPrev} worst={worst?.i ?? null} />
          </section>
        </div>

        {p.reasons ? (
          <section className="card col" aria-label="By buying reason">
            <div className="row wrap g12 pad" style={{ paddingBottom: 12 }}><h2 className="an-h">By buying reason</h2><span className="xs mut">Companies whose emails started in this period</span></div>
            {p.reasons.callout && <div className="an-callout"><Ico k="spark" s={16} /><span className="f1"><b>{p.reasons.callout.label}</b> got human replies {p.reasons.callout.lift.toFixed(1)}× as often as your other reasons.</span>
              {!p.tuned.boosted.includes(p.reasons.callout.key) && <button className="btn s p" onClick={() => run(() => tuneReason(p.reasons!.callout!.key, 'boost'))}>Find more of these</button>}</div>}
            {p.reasons.rows.length ? <div className="an-scroll an-only-d"><table className="tbl sm an-num an-reasons">
              <thead><tr><th>Reason</th><th>Companies</th><th>Human reply</th><th>Interested</th><th>Meetings</th><th>To meeting</th><th><span className="sr">Tune</span></th></tr></thead>
              <tbody>{p.reasons.rows.map((r) => {
                const boosted = p.tuned.boosted.includes(r.key), muted = p.tuned.muted.includes(r.key);
                return (
                  <tr key={r.key} className={muted ? 'off' : ''}>
                    <td><span className="b">{r.label}</span>{boosted && <span className="chip lav" style={{ marginLeft: 8 }}>Boosted</span>}{muted && <span className="chip gray" style={{ marginLeft: 8 }}>Switched off</span>}</td>
                    <td>{r.sent}{r.sent < 5 && <span className="xs mut" title="Fewer than 5 companies: early"> · early</span>}</td>
                    <td><span className="an-inline"><i style={{ width: `${(r.humanRate / ratesMax) * 100}%` }} /></span>{pctS(r.humanRate, 0)}</td>
                    <td>{pctS(r.positiveRate, 0)}</td><td>{r.meetings}</td><td>{pctS(r.meetingRate, 0)}</td>
                    <td className="an-act">{r.key !== 'manual' && (boosted || muted
                      ? <button className="an-link" onClick={() => run(() => tuneReason(r.key, 'reset'))}>Undo</button>
                      : <><button className="an-link" onClick={() => run(() => tuneReason(r.key, 'boost'))}>Boost</button><button className="an-link" onClick={() => run(() => tuneReason(r.key, 'mute'))}>Mute</button></>)}</td>
                  </tr>
                );
              })}</tbody></table></div> : null}
            {p.reasons.rows.length ? <ul className="an-mlist">{p.reasons.rows.map((r) => {
              const boosted = p.tuned.boosted.includes(r.key), muted = p.tuned.muted.includes(r.key);
              return (
                <li key={r.key} className={muted ? 'off' : ''}>
                  <div className="row g8"><span className="b f1">{r.label}</span><strong className="an-num">{pctS(r.humanRate, 0)}</strong></div>
                  <span className="an-inline wide"><i style={{ width: `${(r.humanRate / ratesMax) * 100}%` }} /></span>
                  <div className="row g8 xs mut"><span className="f1">{r.sent} companies{r.sent < 5 ? ' · early' : ''} · {pctS(r.positiveRate, 0)} interested · {r.meetings} {r.meetings === 1 ? 'meeting' : 'meetings'}</span>
                    {boosted && <span className="chip lav">Boosted</span>}{muted && <span className="chip gray">Off</span>}
                    {r.key !== 'manual' && (boosted || muted
                      ? <button className="an-link" onClick={() => run(() => tuneReason(r.key, 'reset'))}>Undo</button>
                      : <><button className="an-link" onClick={() => run(() => tuneReason(r.key, 'boost'))}>Boost</button><button className="an-link" onClick={() => run(() => tuneReason(r.key, 'mute'))}>Mute</button></>)}</div>
                </li>
              );
            })}</ul> : <p className="sm mut pad" style={{ margin: 0 }}>Fills in once companies found for different reasons have been emailed.</p>}
          </section>
        ) : p.reasonTeaser !== null
          ? <Locked title="By buying reason" text={`See which of your reasons turn into replies and meetings, and boost or mute each in one click.`} plan="Pro" />
          : <Locked title="By buying reason" text="See which reasons turn into replies and meetings, and boost or mute each in one click." plan="Pro and Scale" />}

        {p.steps && p.assists ? (
          <div className="an-row">
            <section className="card pad col g12 an-wide" aria-label="Which email gets the reply">
              <h2 className="an-h">Which email gets the reply</h2>
              {p.steps.perStep.length ? <div className="col g12">{p.steps.perStep.map((s) => (
                <div key={s.label} className="an-step" title={`${s.replies} replies from ${s.sent} sent`}>
                  <span className="sm">{s.label}</span>
                  <DotStrip sent={s.sent} hit={s.replies} per={stepPer} />
                  <span className="an-num sm"><b>{pctS(s.rate)}</b> <span className="mut xs">{s.replies} of {s.sent}</span></span>
                </div>
              ))}<span className="xs mut row g6"><i className="an-k" style={{ background: INK }} />Got the reply <i className="an-k hollow" style={{ marginLeft: 8 }} />Sent{stepPer > 1 ? ` · each dot is about ${stepPer} emails` : ''}</span></div>: <p className="sm mut" style={{ margin: 0 }}>Fills in once emails go out.</p>}
              {fresh && std ? (
                <div className="an-split">
                  <div className="col g4 f1"><strong className="sm">Follow-ups written around fresh news</strong>
                    <span className="xs mut">Before each follow-up we look at the company again. When something new turned up, the follow-up was written around it.</span></div>
                  <div className="an-vs">
                    <div><span className="an-kv sm2">{fresh.sent ? pctS(fresh.rate) : '–'}</span><span className="xs mut">With fresh news · {fresh.replies}/{fresh.sent}</span></div>
                    <div><span className="an-kv sm2 mut">{std.sent ? pctS(std.rate) : '–'}</span><span className="xs mut">Standard · {std.replies}/{std.sent}</span></div>
                  </div>
                  <span className="xs mut an-full">{freshLift ? `Fresh-news follow-ups got ${freshLift.toFixed(1)}× the reply rate.` : 'Under 10 of each so far, so treat any difference as early.'}</span>
                </div>
              ) : <span className="xs mut">Fresh-news follow-ups against standard ones are part of Pro and Scale.</span>}
            </section>
            <section className="card pad col g12 an-side" aria-label="LinkedIn and calls">
              <h2 className="an-h">LinkedIn and calls</h2>
              {p.assists.tasks ? <>
                <span className="sm">{p.assists.done} of {p.assists.tasks} tasks done</span>
                <div className="an-vs">
                  <div><span className="an-kv sm2">{p.assists.with ? pctS(p.assists.withRate) : '–'}</span><span className="xs mut">Replied, with a task done ({p.assists.with})</span></div>
                  <div><span className="an-kv sm2 mut">{p.assists.without ? pctS(p.assists.withoutRate) : '–'}</span><span className="xs mut">Without ({p.assists.without})</span></div>
                </div>
              </> : <p className="sm mut" style={{ margin: 0 }}>No LinkedIn or call steps for companies emailed in this period. Add one to your sequence in Outreach to see whether it lifts replies.</p>}
            </section>
          </div>
        ) : <Locked title="Which email gets the reply" text="Reply share for the first email and each follow-up, and how follow-ups written around fresh news compare." plan="Starter" />}

        <div className="an-row">
          <section className="card col an-wide" aria-label="Mailbox health">
            <div className="row pad" style={{ paddingBottom: 12 }}><h2 className="an-h">Mailbox health</h2><Link className="btn s ml" href="/app/outreach">Manage mailboxes</Link></div>
            {p.health.length ? <><ul className="an-mlist">{p.health.map((m) => {
              const miss = m.dns ? (['spf', 'dkim', 'dmarc'] as const).filter((x) => !m.dns![x]).map((x) => x.toUpperCase()) : [];
              return (
                <li key={m.id}>
                  <div className="row g8"><span className="b ell f1">{m.email}</span><span className={`chip ${m.status === 'Active' ? 'mint' : m.status === 'Paused' ? 'gray' : 'pea'}`}>{m.status}</span></div>
                  <div className="an-mgrid an-num">
                    <div><span>Today</span><b>{m.used}/{m.cap}{m.cap < m.ramp ? ' held' : ''}</b></div>
                    <div><span>Warm-up</span><b>{m.ramp >= m.max ? 'Done' : `Day ${Math.min(m.day, 21)}/21`}</b></div>
                    <div><span>Bounced</span><b style={{ color: m.bounce !== null && m.bounce > 3 && m.sent7 >= 20 ? 'var(--bad)' : undefined }}>{pctS(m.bounce)}</b></div>
                    <div><span>Replied</span><b>{pctS(m.reply)}</b></div>
                  </div>
                  <span className="xs mut">Replies checked {ago(m.polled)} · {pctS(m.optout)} opted out{miss.length ? <> · <span style={{ color: 'var(--warn)' }}>{miss.join(', ')} missing</span></> : ''}</span>
                </li>
              );
            })}</ul><div className="an-scroll an-only-d"><table className="tbl tight sm an-num">
              <thead><tr><th>Mailbox</th><th>Warm-up</th><th>Today</th><th title="Last 7 days. Pauses itself above 5%.">Bounced</th><th title="Last 30 days">Opted out</th><th title="Last 30 days, human replies">Replied</th><th>Status</th></tr></thead>
              <tbody>{p.health.map((m) => {
                const miss = m.dns ? (['spf', 'dkim', 'dmarc'] as const).filter((x) => !m.dns![x]).map((x) => x.toUpperCase()) : [];
                return (
                  <tr key={m.id}>
                    <td><span className="ell b" style={{ display: 'block', maxWidth: 230 }}>{m.email}</span><span className="xs mut">Replies checked {ago(m.polled)}{miss.length ? <> · <span style={{ color: 'var(--warn)' }}>{miss.join(', ')} missing</span></> : ''}</span></td>
                    <td>{m.ramp >= m.max ? 'Done' : <span className="col"><span>Day {Math.min(m.day, 21)}/21</span><span className="an-track sm3"><i style={{ width: `${(Math.min(m.day, 21) / 21) * 100}%` }} /></span></span>}</td>
                    <td title={m.cap < m.ramp ? 'Held lower until SPF, DKIM and DMARC are all set' : undefined}>{m.used}/{m.cap}{m.cap < m.ramp && <span className="xs" style={{ color: 'var(--warn)' }}> held</span>}</td>
                    <td style={{ color: m.bounce !== null && m.bounce > 3 && m.sent7 >= 20 ? 'var(--bad)' : undefined }}>{m.sent7 < 20 ? <span className="mut" title="Too few emails this week to judge">{pctS(m.bounce)}</span> : pctS(m.bounce)}</td>
                    <td>{pctS(m.optout)}</td>
                    <td>{pctS(m.reply)}</td>
                    <td><span className={`chip ${m.status === 'Active' ? 'mint' : m.status === 'Paused' ? 'gray' : 'pea'}`}>{m.status}</span></td>
                  </tr>
                );
              })}</tbody></table></div></> : <div className="empty" style={{ margin: 16 }}>No mailbox yet. <Link href="/app/outreach" style={{ textDecoration: 'underline' }}>Connect one</Link>.</div>}
            <p className="xs mut pad" style={{ margin: 0, paddingTop: 10 }}>A mailbox pauses itself if more than 5% of the last week’s emails bounce. {p.refunds ? `${p.refunds} lookup credit${p.refunds === 1 ? ' was' : 's were'} returned in this period for addresses that bounced.` : 'Credits for addresses that bounce are returned automatically.'}</p>
          </section>
          <section className="card pad col g16 an-side" aria-label="This month’s allowance">
            <h2 className="an-h">This month’s allowance</h2>
            {([
              ['Companies', p.quota.used, p.quota.month, `${fmt(p.quota.used)} of ${fmt(p.quota.month)} used`],
              ['Lookup credits', p.quota.monthlyTotal - p.quota.monthly, p.quota.monthlyTotal, `${fmt(p.quota.monthly)} of ${fmt(p.quota.monthlyTotal)} left`],
              ['Not-a-fit swaps', Math.min(p.quota.swaps, p.quota.swapCap), p.quota.swapCap, `${fmt(Math.min(p.quota.swaps, p.quota.swapCap))} of ${fmt(p.quota.swapCap)} used`],
            ] as [string, number, number, string][]).map(([l, a, b, t]) => (
              <div key={l} className="col g6"><div className="row sm"><span>{l}</span><span className="ml an-num mut">{t}</span></div><div className="an-track"><i style={{ width: `${b ? Math.min(100, (a / b) * 100) : 0}%`, background: b && a / b > 0.9 ? 'var(--acc)' : INK }} /></div></div>
            ))}
            <div className="row sm" style={{ borderTop: '1px solid var(--line2)', paddingTop: 12 }}><span>Credit packs</span><span className="ml an-num b">{fmt(p.quota.packs)} left</span></div>
            <span className="xs mut">Monthly credits are used first and reset on the 1st. Pack credits never expire.</span>
          </section>
        </div>

        {p.level === 'team' ? (
          <section className="card col" aria-label="By sender">
            <div className="row wrap g12 pad" style={{ paddingBottom: 12 }}><h2 className="an-h">By sender</h2><span className="xs mut">One mailbox per teammate or client compares them side by side</span><span className="chip gray ml">{p.pending} waiting for approval</span></div>
            <ul className="an-mlist">{p.health.map((m) => (
              <li key={m.id}><div className="row g8"><span className="b ell f1">{m.email}</span><strong className="an-num">{m.team ? pctS(m.team.humanRate, 0) : '–'}</strong></div>
                <span className="xs mut">{m.team?.companies ?? 0} companies · {m.team?.sent ?? 0} emails · {m.team?.positive ?? 0} interested · {m.team?.meetings ?? 0} meetings</span></li>
            ))}</ul>
            <div className="an-scroll an-only-d"><table className="tbl sm an-num">
              <thead><tr><th>Sender</th><th>Companies</th><th>Emails</th><th>Human reply</th><th>Interested</th><th>Meetings</th></tr></thead>
              <tbody>{p.health.map((m) => <tr key={m.id}><td className="b">{m.email}</td><td>{m.team?.companies ?? 0}</td><td>{m.team?.sent ?? 0}</td><td>{m.team ? pctS(m.team.humanRate, 0) : '–'}</td><td>{m.team?.positive ?? 0}</td><td>{m.team?.meetings ?? 0}</td></tr>)}</tbody>
            </table></div>
          </section>
        ) : <Locked title="By sender" text={p.level === 'full' ? 'You can filter everything by sender at the top. Scale adds every sender side by side, with the approval backlog.' : 'Compare senders side by side: emails, replies, meetings and the approval backlog.'} plan="Scale" />}
      </div>
    </>
  );
}
