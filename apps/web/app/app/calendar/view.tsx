'use client';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { TopBar, useShell } from '@/components/shell';
import { Ico } from '@/components/icons';
import { meetingOutcome } from './actions';

export interface Brief {
  id: string; title: string; start: string; end: string | null; join: string | null; outcome: string | null; provider: string;
  oppId: string; company: string; domain: string; industry: string | null; size: string | null; country: string | null;
  person: string | null; role: string | null; email: string | null;
  signal: { label: string; evidence: string; at: string; url: string | null } | null; whyNow: string | null; combo: string | null;
  reply: { text: string; cls: string | null; at: string } | null;
}
export type CalItem =
  | { kind: 'meeting'; at: string; brief: Brief }
  | { kind: 'task'; at: string; id: string; type: string; title: string; company: string | null; overdue: boolean }
  | { kind: 'followup'; at: string; id: string; step: number; company: string; person: string | null };
type Filter = 'all' | 'meeting' | 'task' | 'followup';

const OUTCOMES: [string, string][] = [['held', 'Held'], ['no_show', 'No-show'], ['rescheduled', 'Rescheduled'], ['won', 'Won'], ['lost', 'Lost']];
const TASK: Record<string, string> = { linkedin_invite: 'LinkedIn invite', linkedin_message: 'LinkedIn message', call_task: 'Call' };
const DAY = 86_400_000;

export function CalendarView(p: {
  view: 'agenda' | 'week'; weekOff: number; tz: string; from: string; days: number; today: string; workDays: number[]; hours: [number, number];
  items: CalItem[]; waiting: Brief[]; busy: { start: string; end: string }[] | null; busyOn: boolean; busyFailed: boolean;
  connection: { kind: 'google' | 'microsoft'; account: string; checkedAt: string | null } | null; bookingLink: string | null; selected: string | null;
}) {
  const router = useRouter();
  const { run, toast } = useShell();
  const [filter, setFilter] = useState<Filter>('all');
  const briefs = useMemo(() => [...p.items.flatMap((x) => (x.kind === 'meeting' ? [x.brief] : [])), ...p.waiting], [p.items, p.waiting]);
  const nextUp = briefs.filter((b) => new Date(b.start) > new Date()).sort((a, b) => a.start.localeCompare(b.start))[0];
  const [sel, setSel] = useState<string | null>(p.selected ?? nextUp?.id ?? p.waiting[0]?.id ?? null);
  const [sheet, setSheet] = useState(false);
  const cur = briefs.find((b) => b.id === sel) ?? null;

  const fmtT = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: p.tz, hour: 'numeric', minute: '2-digit' });
  const ymd = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: p.tz }).format(new Date(iso));
  const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const go = (q: Record<string, string | null>) => {
    const u = new URLSearchParams({ v: p.view, ...(p.weekOff ? { w: String(p.weekOff) } : {}), ...(p.busyOn ? { busy: '1' } : {}) });
    for (const [k, v] of Object.entries(q)) if (v === null) u.delete(k); else u.set(k, v);
    router.push(`/app/calendar?${u}`);
  };
  const shown = p.items.filter((x) => filter === 'all' || x.kind === filter);
  const days = Array.from({ length: p.days }, (_, i) => ymd(new Date(new Date(p.from).getTime() + i * DAY + 12 * 3_600_000).toISOString()));
  const byDay = (d: string) => shown.filter((x) => ymd(x.at) === d);
  const busyOn = (d: string) => (p.busy ?? []).filter((b) => ymd(b.start) === d);
  const open = (id: string) => { setSel(id); setSheet(true); };
  const counts = { meeting: p.items.filter((x) => x.kind === 'meeting').length, task: p.items.filter((x) => x.kind === 'task').length, followup: p.items.filter((x) => x.kind === 'followup').length };
  const weekDays = days.filter((d) => p.workDays.includes(((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7) + 1) || byDay(d).length);
  const sub = p.view === 'week'
    ? `${dayLabel(days[0]!)} to ${dayLabel(days[days.length - 1]!)}`
    : 'Today and the next two weeks';

  const card = (b: Brief, compact = false) => {
    const past = new Date(b.end ?? b.start) < new Date();
    const state = b.outcome ? 'done' : past ? 'due' : 'up';
    return (
      <button key={b.id} className={`cl-mt ${state}${sel === b.id ? ' on' : ''}${compact ? ' compact' : ''}`} onClick={() => open(b.id)} aria-label={`${b.person ?? b.company}, ${fmtT(b.start)}. Open the brief`}>
        <span className="cl-mtime">{fmtT(b.start)}{b.end && !compact ? `–${fmtT(b.end)}` : ''}</span>
        <span className="cl-mwho"><b>{b.person ?? b.company}</b>{b.person && <span className="mut"> · {b.company}</span>}</span>
        {!compact && <span className="xs mut ell">{b.signal ? `${b.combo ?? b.signal.label}` : b.title}</span>}
        {state === 'due' && <span className="chip pea cl-tag">Add outcome</span>}
        {state === 'done' && <span className="chip gray cl-tag">{OUTCOMES.find(([k]) => k === b.outcome)?.[1]}</span>}
      </button>
    );
  };
  const taskChip = (t: Extract<CalItem, { kind: 'task' }>) => (
    <Link key={t.id} href="/app/tasks" className={`cl-task${t.overdue ? ' late' : ''}`} title={t.title}>
      <Ico k={t.type === 'call_task' ? 'people' : 'mail'} s={12} /><span className="ell">{TASK[t.type] ?? 'Task'}{t.company ? ` · ${t.company}` : ''}</span>{t.overdue && <span className="cl-late">late</span>}
    </Link>
  );
  const fuRow = (f: Extract<CalItem, { kind: 'followup' }>) => (
    <div key={f.id} className="cl-fu"><Ico k="outreach" s={12} /><span className="ell">Follow-up {f.step} to {f.person ? `${f.person} at ` : ''}{f.company}</span><span className="ml cl-num">{fmtT(f.at)}</span></div>
  );

  const agenda = (list: string[]) => list.map((d) => {
    const its = byDay(d);
    const isToday = d === p.today;
    if (!its.length && !isToday && !busyOn(d).length) return null;
    const tk = its.filter((x): x is Extract<CalItem, { kind: 'task' }> => x.kind === 'task');
    const mt = its.filter((x): x is Extract<CalItem, { kind: 'meeting' }> => x.kind === 'meeting');
    const fu = its.filter((x): x is Extract<CalItem, { kind: 'followup' }> => x.kind === 'followup');
    return (
      <section key={d} className="cl-day" aria-label={dayLabel(d)}>
        <h3 className="cl-dh">{isToday ? <>Today <span className="mut">· {dayLabel(d)}</span></> : dayLabel(d)}</h3>
        {tk.length > 0 && <div className="cl-tasks">{tk.map(taskChip)}</div>}
        {mt.map((m) => card(m.brief))}
        {p.busyOn && busyOn(d).map((b) => <div key={b.start} className="cl-busy">Busy {fmtT(b.start)}–{fmtT(b.end)}</div>)}
        {fu.length > 0 && <div className="cl-fus">{fu.map(fuRow)}</div>}
        {!its.length && isToday && <p className="sm mut" style={{ margin: 0 }}>Nothing booked or due today.</p>}
      </section>
    );
  });

  const [h0, h1] = p.hours;
  const H = 44; // px per hour
  const pos = (iso: string) => { const t = new Date(iso); const hh = Number(t.toLocaleString('en-US', { timeZone: p.tz, hour: 'numeric', hour12: false })) % 24; const mm = Number(t.toLocaleString('en-US', { timeZone: p.tz, minute: 'numeric' })); return Math.max(0, Math.min(h1 - h0, hh + mm / 60 - h0)) * H; };

  return (
    <>
      <TopBar title="Calendar" sub={sub} right={
        <div className="row wrap g8">
          <div className="seg" role="group" aria-label="View">{(['agenda', 'week'] as const).map((v) => <button key={v} className={p.view === v ? 'on' : ''} aria-pressed={p.view === v} onClick={() => go({ v, w: null })}>{v === 'agenda' ? 'Agenda' : 'Week'}</button>)}</div>
          {p.view === 'week' && <div className="row g4"><button className="ib" aria-label="Previous week" onClick={() => go({ w: String(p.weekOff - 1) })}><Ico k="lt" s={15} /></button><button className="btn s" onClick={() => go({ w: null })} disabled={!p.weekOff}>This week</button><button className="ib" aria-label="Next week" onClick={() => go({ w: String(p.weekOff + 1) })}><Ico k="rt" s={15} /></button></div>}
        </div>} />
      <div className="content cl">
        <div className="row wrap g8 cl-bar">
          {([['all', 'All outbound'], ['meeting', `Meetings · ${counts.meeting}`], ['task', `Calls & LinkedIn · ${counts.task}`], ['followup', `Follow-ups · ${counts.followup}`]] as [Filter, string][]).map(([k, l]) => (
            <button key={k} className={`fbtn${filter === k ? ' on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
          ))}
          {p.connection && <button className={`fbtn${p.busyOn ? ' on' : ''}`} aria-pressed={p.busyOn} onClick={() => go({ busy: p.busyOn ? null : '1' })}>Show busy times</button>}
          <span className="ml row g8 cl-conn">
            {p.connection
              ? <span className="chip mint" title={p.connection.account}>{p.connection.kind === 'google' ? 'Google Calendar' : 'Outlook'} synced{p.connection.checkedAt ? ` · ${ago(p.connection.checkedAt)}` : ''}</span>
              : <Link className="chip pea" href="/app/integrations">Connect a calendar</Link>}
            {p.bookingLink && <button className="btn s" onClick={() => { navigator.clipboard?.writeText(p.bookingLink!); toast('Booking link copied'); }}>Copy booking link</button>}
          </span>
        </div>
        {p.busyFailed && <div className="hero sm">Your calendar didn’t answer in time, so busy times aren’t shown. Try again in a minute.</div>}
        {!p.connection && <div className="hero sm">Connect Google or Outlook Calendar in Integrations: meetings with your contacts then appear here on their own, their follow-ups stop, and Analytics counts them. Only meetings with your contacts are kept.</div>}

        <div className="cl-split">
          <div className="cl-main">
            {p.waiting.length > 0 && filter !== 'task' && filter !== 'followup' && (
              <section className="cl-day cl-wait" aria-label="Waiting for an outcome">
                <h3 className="cl-dh">How did these go? <span className="mut">· {p.waiting.length}</span></h3>
                {p.waiting.map((b) => card(b))}
              </section>
            )}
            {p.view === 'week' ? (
              <>
                <div className="cl-week" style={{ gridTemplateColumns: `48px repeat(${weekDays.length}, minmax(0,1fr))` }}>
                  <span />
                  {weekDays.map((d) => <div key={d} className={`cl-wh${d === p.today ? ' today' : ''}`}>{dayLabel(d)}</div>)}
                  <span className="cl-wl">To do</span>
                  {weekDays.map((d) => {
                    const its = byDay(d);
                    const fu = its.filter((x) => x.kind === 'followup').length;
                    return <div key={d} className="cl-wtop">{its.filter((x): x is Extract<CalItem, { kind: 'task' }> => x.kind === 'task').map(taskChip)}{fu > 0 && <span className="cl-fuc" title={its.filter((x): x is Extract<CalItem, { kind: 'followup' }> => x.kind === 'followup').map((f) => `Follow-up ${f.step} · ${f.company}`).join('\n')}><Ico k="outreach" s={11} />{fu} follow-up{fu > 1 ? 's' : ''}</span>}</div>;
                  })}
                  <div className="cl-hours" style={{ height: (h1 - h0) * H }}>{Array.from({ length: h1 - h0 }, (_, i) => <span key={i} style={{ top: i * H }}>{((h0 + i) % 12) || 12}{h0 + i < 12 ? 'am' : 'pm'}</span>)}</div>
                  {weekDays.map((d) => (
                    <div key={d} className={`cl-col${d === p.today ? ' today' : ''}`} style={{ height: (h1 - h0) * H }}>
                      {busyOn(d).map((b) => <i key={b.start} className="cl-bblk" style={{ top: pos(b.start), height: Math.max(8, pos(b.end) - pos(b.start)) }} title={`Busy ${fmtT(b.start)}–${fmtT(b.end)}`} />)}
                      {byDay(d).filter((x): x is Extract<CalItem, { kind: 'meeting' }> => x.kind === 'meeting').map((m) => (
                        <div key={m.brief.id} className="cl-place" style={{ top: pos(m.brief.start), height: Math.max(44, pos(m.brief.end ?? new Date(new Date(m.brief.start).getTime() + 30 * 60_000).toISOString()) - pos(m.brief.start)) }}>{card(m.brief, true)}</div>
                      ))}
                    </div>
                  ))}
                </div>
                <div className="cl-weeklist">{agenda(weekDays)}</div>
              </>
            ) : <div className="col g16">{agenda(days)}</div>}
            {!p.items.length && !p.waiting.length && <div className="empty">Nothing in this window yet. Meetings booked with your contacts, calls and LinkedIn steps, and scheduled follow-ups show up here.</div>}
          </div>
          <aside className={`cl-brief card${sheet ? ' open' : ''}`} aria-label="Meeting brief">
            {cur ? <BriefCard b={cur} fmtT={fmtT} tz={p.tz} onClose={() => setSheet(false)} onOutcome={(o) => run(() => meetingOutcome(cur.id, o as never))} />
              : <div className="col g8 pad"><h2 className="an-h">Meeting brief</h2><p className="sm mut" style={{ margin: 0 }}>Pick a meeting to see why they’re worth the call, the reply that got you here, and to record how it went.</p></div>}
          </aside>
          {sheet && <button className="cl-scrim" aria-label="Close the brief" onClick={() => setSheet(false)} />}
        </div>
      </div>
    </>
  );
}

function ago(iso: string) { const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; }
const daysAgo = (iso: string) => { const d = Math.round((Date.now() - new Date(iso).getTime()) / DAY); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };

function BriefCard({ b, fmtT, tz, onClose, onOutcome }: { b: Brief; fmtT: (iso: string) => string; tz: string; onClose: () => void; onOutcome: (o: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollTo({ top: 0 }); }, [b.id]);
  const upcoming = new Date(b.end ?? b.start) > new Date();
  const soon = upcoming && new Date(b.start).getTime() - Date.now() < 15 * 60_000;
  const date = new Date(b.start).toLocaleDateString('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <div ref={ref} className="col cl-bwrap">
      <div className="cl-bhead">
        <div className="row g8"><span className="cl-av">{(b.person ?? b.company)[0]}</span>
          <div className="col f1" style={{ minWidth: 0 }}><strong className="ell">{b.person ?? b.company}</strong><span className="xs mut ell">{b.role ? `${b.role} · ` : ''}{b.company}</span></div>
          <button className="ib cl-close" onClick={onClose} aria-label="Close"><Ico k="x" s={15} /></button></div>
        <div className="row wrap g8 sm"><span className="b">{date}</span><span className="mut">{fmtT(b.start)}{b.end ? `–${fmtT(b.end)}` : ''}</span></div>
        <div className="row wrap g8">
          {b.join && upcoming && <a className={`btn s${soon ? ' p' : ''}`} href={b.join} target="_blank" rel="noreferrer">Join call</a>}
          <Link className="btn s" href={`/app/companies?open=${b.oppId}`}>Open company</Link>
          {b.reply && <Link className="btn s" href="/app/inbox">Open thread</Link>}
        </div>
      </div>
      <div className="cl-bsec">
        <h3 className="cl-bh">Why now</h3>
        {b.signal ? <>
          <span className="sm"><b>{b.combo ?? b.signal.label}</b> <span className="mut">· {daysAgo(b.signal.at)}</span></span>
          {b.signal.evidence && <p className="sm mut" style={{ margin: 0 }}>{b.signal.url ? <a href={b.signal.url} target="_blank" rel="noreferrer" className="cl-ul">{b.signal.evidence}</a> : b.signal.evidence}</p>}
        </> : <span className="sm mut">Added by you, not from a signal.</span>}
        {b.whyNow && <p className="sm" style={{ margin: 0 }}>{b.whyNow}</p>}
      </div>
      <div className="cl-bsec">
        <h3 className="cl-bh">The company</h3>
        <span className="sm">{[b.industry, b.size && `${b.size} people`, b.country].filter(Boolean).join(' · ') || 'No details yet'}</span>
        <a className="sm cl-ul" href={`https://${b.domain}`} target="_blank" rel="noreferrer">{b.domain}</a>
      </div>
      <div className="cl-bsec">
        <h3 className="cl-bh">What they said</h3>
        {b.reply ? <><blockquote className="cl-quote">{b.reply.text || '(empty reply)'}</blockquote><span className="xs mut">{daysAgo(b.reply.at)}{b.email ? ` · ${b.email}` : ''}</span></> : <span className="sm mut">Booked without a reply in Frithly{b.email ? ` · ${b.email}` : ''}.</span>}
      </div>
      <div className="cl-bsec">
        <h3 className="cl-bh">{upcoming ? 'After the call' : 'How did it go?'}</h3>
        <div className="row wrap g6">{OUTCOMES.map(([k, l]) => <button key={k} className={`fbtn${b.outcome === k ? ' on' : ''}`} aria-pressed={b.outcome === k} onClick={() => onOutcome(k)}>{l}</button>)}</div>
        <span className="xs mut">Won and Lost move the deal. No-show adds a task to offer a new time.</span>
      </div>
    </div>
  );
}
