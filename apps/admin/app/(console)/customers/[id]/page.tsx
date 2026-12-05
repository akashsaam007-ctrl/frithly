import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PLANS, founderEmail, healthScore, planLimits, trialStatus, upgradeSignal, usageChange, views7, type Outreach, type PlanKey } from '@frithly/core';
import {
  activity, adminAudit, adminNotes, and, companies, count, db, lookupBalance, workspaceFacts, desc, eq, gte, mailboxes, members, messages, monthKey, opportunities, signals, sql, usage, users, workspaces,
} from '@/lib/db';
import { costsThisMonth, mrrOf, wsIntegrationErrors } from '@/lib/data';
import { PLAN_NAME, ago, day, pct, usd, usd2 } from '@/lib/fmt';
import { Flash } from '@/components/flash';
import { Confirm } from '@/components/nav';
import { paddleDashboard } from '@/lib/paddle';
import {
  addNote, applyDiscount, sendFounderEmail, extendTrial, grantLookups, pauseMailbox, resetOnboarding, resync, retune, setBonus, setPlan, suspend, unpauseMailbox, unsuspend, viewAs,
} from '../../../actions';

const INT_NAME: Record<string, string> = { google: 'Google Calendar', microsoft: 'Outlook calendar', calcom: 'Cal.com', calendly: 'Calendly', slack: 'Slack', zapier: 'Zapier' };

export default async function Customer({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string; compose?: string }> }) {
  const { id } = await params;
  const { msg, compose } = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [w] = await db.select().from(workspaces).where(eq(workspaces.id, id));
  if (!w) notFound();
  const d14 = new Date(Date.now() - 14 * 86_400_000);
  const [[facts], pages, team, [u], bal, cost, mbs, mstats, opps, rejected, [pending], notes, log] = await Promise.all([
    workspaceFacts(db, [id]),
    db.select({ path: activity.path, n: count() }).from(activity).where(and(eq(activity.workspaceId, id), gte(activity.at, d14))).groupBy(activity.path).orderBy(desc(count())).limit(8),
    db.select({ email: users.email, name: users.name, role: members.role }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.workspaceId, id)),
    db.select().from(usage).where(and(eq(usage.workspaceId, id), eq(usage.month, monthKey()))),
    lookupBalance(w, planLimits((w.plan === 'expired' ? 'trial' : w.plan) as PlanKey, w.addons).lookupCredits),
    costsThisMonth(id),
    db.select().from(mailboxes).where(eq(mailboxes.workspaceId, id)),
    db.select({
      mb: messages.mailboxId,
      sent: sql<number>`count(*) filter (where ${messages.direction} = 'out')::int`,
      bounced: sql<number>`count(*) filter (where ${messages.classification} = 'bounce')::int`,
      optout: sql<number>`count(*) filter (where ${messages.classification} = 'optout')::int`,
    }).from(messages).where(and(eq(messages.workspaceId, id), gte(messages.at, d14))).groupBy(messages.mailboxId),
    db.select({ o: opportunities, c: companies.name, d: companies.domain, s: signals.label }).from(opportunities)
      .innerJoin(companies, eq(companies.id, opportunities.companyId)).leftJoin(signals, eq(signals.id, opportunities.signalId))
      .where(eq(opportunities.workspaceId, id)).orderBy(desc(opportunities.createdAt)).limit(15),
    db.select().from(companies).where(and(eq(companies.workspaceId, id), eq(companies.fit, 'no'))).orderBy(desc(companies.fitCheckedAt)).limit(12),
    db.select({ n: count() }).from(companies).where(and(eq(companies.workspaceId, id), sql`${companies.fit} is null and ${companies.source} <> 'import'`)),
    db.select().from(adminNotes).where(eq(adminNotes.workspaceId, id)).orderBy(desc(adminNotes.createdAt)).limit(20),
    db.select().from(adminAudit).where(eq(adminAudit.workspaceId, id)).orderBy(desc(adminAudit.at)).limit(20),
  ]);
  const c = cost.rows.get(id) ?? { ai: 0, email: 0, phone: 0, fit: 0, credits: 0, cost: 0, real: false };
  const rev = mrrOf(w);
  const errs = wsIntegrationErrors(w);
  const tuning = w.prefs?.tuning?.subtypes ?? {};
  const hidden = <input type="hidden" name="ws" value={id} />;
  const back = <input type="hidden" name="back" value={`/customers/${id}`} />;
  const health = healthScore(facts);
  const trial = trialStatus(facts), up = upgradeSignal(facts), change = usageChange(facts);
  const owner = team.find((t) => t.role === 'owner') ?? team[0];
  const kind: Outreach = (['checkin', 'stuck', 'convert', 'upgrade'] as const).find((k) => k === compose)
    ?? (up ? 'upgrade' : trial?.stage === 'hot' ? 'convert' : trial?.stage === 'risk' ? 'stuck' : 'checkin');
  const founder = process.env.ADMIN_NAME ?? (process.env.ADMIN_EMAIL ?? '').split('@')[0].replace(/^\w/, (c) => c.toUpperCase());
  const draft = founderEmail(kind, { first: (owner?.name ?? '').split(' ')[0], company: w.name, reasons: up?.reasons ?? trial?.reasons ?? health.reasons, daysLeft: trial?.daysLeft, to: up?.to, founder });
  const connected = Object.entries(w.integrations ?? {}).filter(([k, v]) => k !== 'bookingLink' && v);

  return (
    <>
      <div className="row wrap">
        <div className="col"><Link href="/customers" className="xs mut">← Customers</Link><h1>{w.name}</h1></div>
        <span className="chip acc">{PLAN_NAME[w.plan]}</span>
        {w.suspended && <span className="chip bad">Suspended: {w.suspended.reason}</span>}
        <form action={viewAs} className="ml">{hidden}<button className="btn p" title="Opens their workspace read-only for 1 hour; logged">View as user</button></form>
      </div>
      <Flash msg={msg} />

      <div className="grid">
        <section className="card">
          <h2>Health and buying signals</h2>
          <div className="row" style={{ alignItems: 'baseline', gap: 8 }}><b style={{ fontSize: 28 }} className="num">{health.score}</b><span className={`chip ${health.band === 'healthy' ? 'ok' : health.band === 'watch' ? 'warn' : 'bad'}`}>{health.band === 'healthy' ? 'Healthy' : health.band === 'watch' ? 'Watch' : 'At risk'}</span></div>
          {health.reasons.length > 0 && <p className="sm" style={{ margin: '6px 0 0' }}>{health.reasons.join(' · ')}</p>}
          {trial && trial.stage !== 'ok' && <p className="sm" style={{ margin: '8px 0 0' }}><span className={`chip ${trial.stage === 'hot' ? 'ok' : 'bad'}`}>{trial.stage === 'hot' ? 'Close to buying' : 'Trial slipping'}</span> {trial.daysLeft} days left · {trial.reasons.join(' · ')}</p>}
          {up && <p className="sm" style={{ margin: '8px 0 0' }}><span className="chip acc">Ready for {PLANS[up.to].name}</span> {up.reasons.join(' · ')}</p>}
          {change && <p className="sm" style={{ margin: '8px 0 0' }}><span className={`chip ${change.kind === 'spike' ? 'ok' : 'warn'}`}>{change.kind === 'spike' ? 'Spike' : 'Drop'}</span> {change.text}</p>}
          <hr />
          <dl className="kv">
            <dt>Last seen</dt><dd>{ago(facts.lastSeen)}</dd>
            <dt>Page views, 7 days</dt><dd className="num">{views7(facts)}</dd>
            <dt>Billing page, 14 days</dt><dd>{facts.billingViews14 ? `${facts.billingViews14}× · last ${ago(facts.lastBillingView)}` : 'not opened'}</dd>
            <dt>Sent · replies (14d)</dt><dd className="num">{facts.sent14} · {facts.replies14}</dd>
            <dt>Meetings (30d)</dt><dd className="num">{facts.meetings30}</dd>
            <dt>Most used</dt><dd className="sm">{pages.length ? pages.map((p) => `${p.path.replace('/app', '') || '/'} (${p.n})`).join(', ') : '—'}</dd>
          </dl>
        </section>

        <section className="card" id="email">
          <h2>Email {owner?.email ?? 'the owner'}</h2>
          <div className="row wrap g6" style={{ marginBottom: 10 }}>
            {(['checkin', 'stuck', 'convert', 'upgrade'] as const).map((k) => <Link key={k} href={`/customers/${id}?compose=${k}#email`} className={`chip${k === kind ? ' acc' : ''}`}>{{ checkin: 'Check-in', stuck: 'Help getting started', convert: 'Trial ending', upgrade: 'Upgrade' }[k]}</Link>)}
          </div>
          <form action={sendFounderEmail} className="col" style={{ gap: 8 }} key={kind}>{hidden}{back}
            <input type="hidden" name="kind" value={kind} />
            <input name="subject" defaultValue={draft.subject} aria-label="Subject" />
            <textarea name="body" defaultValue={draft.body} rows={9} aria-label="Message" />
            <div className="row"><span className="xs mut f1">From the Frithly address; replies go to you. Edit it so it sounds like you.</span><Confirm msg={`Send this to ${owner?.email}?`} className="btn p">Send</Confirm></div>
          </form>
        </section>
      </div>

      <div className="grid">
        <section className="card">
          <h2>Account</h2>
          <dl className="kv">
            <dt>Team</dt><dd>{team.map((t) => <div key={t.email}>{t.email} <span className="xs mut">{t.role}</span></div>)}</dd>
            <dt>Website</dt><dd>{w.website ?? '—'} {w.brand?.country ? `· ${w.brand.country}` : ''}</dd>
            <dt>Signed up</dt><dd>{day(w.createdAt)}{w.onboardedAt ? '' : ' · setup not finished'}</dd>
            <dt>Trial ends</dt><dd>{day(w.trialEndsAt)}</dd>
            <dt>Paddle</dt><dd>{w.billingCustomerId ? <a href={`${paddleDashboard()}/customers-v2/${w.billingCustomerId}`} target="_blank" rel="noreferrer">{w.billingSubscriptionId ? 'Subscriber' : 'Customer'} ↗</a> : 'Not a customer'}{w.periodEndsAt ? ` · renews ${day(w.periodEndsAt)}` : ''}</dd>
            <dt>MRR</dt><dd>{rev ? usd(rev) : '—'}</dd>
          </dl>
        </section>

        <section className="card stack">
          <h2>Plan and trial</h2>
          <form action={setPlan} className="row wrap">{hidden}
            <select name="plan" defaultValue={w.plan} aria-label="Plan">{Object.entries(PLAN_NAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <button className="btn">Set plan</button>
          </form>
          <form action={extendTrial} className="row wrap">{hidden}
            <label className="row sm">Add <input name="days" type="number" min="1" max="90" defaultValue={7} aria-label="Days" /> days to the trial</label>
            <button className="btn">Extend</button>
          </form>
          {w.billingSubscriptionId && (
            <form action={applyDiscount} className="row wrap">{hidden}
              <label className="row sm"><input name="pct" type="number" min="1" max="100" defaultValue={20} aria-label="Percent off" />% off for <input name="months" type="number" min="1" max="24" defaultValue={3} aria-label="Months" /> months</label>
              <Confirm msg="Apply this discount to their Paddle subscription?" className="btn">Apply in Paddle</Confirm>
            </form>
          )}
        </section>

        <section className="card stack">
          <h2>Lookups and free extras</h2>
          <p className="sm" style={{ margin: 0 }}><b className="num">{bal.left.toLocaleString()}</b> lookups left: {bal.monthly.toLocaleString()} for this month (plan gives {bal.total.toLocaleString()}){bal.packs ? `, ${bal.packs.toLocaleString()} that never expire` : ''}</p>
          <form action={grantLookups} className="row wrap">{hidden}
            <input name="n" type="number" min="1" defaultValue={100} aria-label="Lookups" />
            <select name="kind" aria-label="How long"><option value="month">this month only</option><option value="pack">never expire</option></select>
            <button className="btn">Give lookups</button>
          </form>
          <form action={setBonus} className="col" style={{ gap: 8 }}>{hidden}
            <div className="row wrap" style={{ gap: 12 }}>
              <label className="f">+250 companies blocks<input name="opportunities" type="number" min="0" defaultValue={w.bonus.opportunities ?? 0} /></label>
              <label className="f">Mailboxes<input name="mailbox" type="number" min="0" defaultValue={w.bonus.mailbox ?? 0} /></label>
              <label className="f">Seats<input name="seat" type="number" min="0" defaultValue={w.bonus.seat ?? 0} /></label>
            </div>
            <div className="row"><span className="xs mut f1">Free, on top of their plan and paid add-ons. More companies also raises their not-a-fit swaps.</span><button className="btn">Save extras</button></div>
          </form>
        </section>

        <section className="card stack">
          <h2>Controls</h2>
          {w.suspended
            ? <form action={unsuspend} className="row">{hidden}<span className="sm f1">Suspended {ago(w.suspended.at)} by {w.suspended.by}.</span><button className="btn">Lift suspension</button></form>
            : <form action={suspend} className="row wrap">{hidden}<input name="reason" placeholder="Reason (they don’t see it)" className="f1" aria-label="Reason" /><Confirm msg={`Suspend ${w.name}? Scanning, sending and lookups stop, and their users see a paused notice.`}>Suspend</Confirm></form>}
          <div className="row wrap">
            <form action={retune}>{hidden}<button className="btn" title="Runs the nightly learning for this workspace now">Re-tune now</button></form>
            <form action={resync}>{hidden}<button className="btn">Clear integration errors + sync</button></form>
            <form action={resetOnboarding}>{hidden}<Confirm msg="Send them back through setup? Their data is kept." className="btn">Reset onboarding</Confirm></form>
          </div>
        </section>

        <section className="card">
          <h2>Usage this month</h2>
          <dl className="kv">
            <dt>Companies released</dt><dd className="num">{u?.opportunities ?? 0}</dd>
            <dt>AI email drafts</dt><dd className="num">{c.ai}</dd>
            <dt>Paid email lookups</dt><dd className="num">{c.email}</dd>
            <dt>Phones found</dt><dd className="num">{c.phone}</dd>
            <dt>Fit checks</dt><dd className="num">{c.fit}</dd>
            <dt>Estimated cost</dt><dd className="num b">{usd2(c.cost)}{rev ? ` · margin ${pct((rev - c.cost) / rev)}` : ''}</dd>
          </dl>
        </section>

        <section className="card">
          <h2>Integrations</h2>
          {connected.length || w.crm ? (
            <table><tbody>
              {connected.map(([k, v]) => { const h = v as { account?: string; checkedAt?: string; lastError?: string | null }; return (
                <tr key={k}><td>{INT_NAME[k] ?? k}<div className="xs mut">{h.account ?? ''}</div></td><td className="sm">{h.checkedAt ? `checked ${ago(h.checkedAt)}` : ''}</td><td>{h.lastError ? <span className="chip bad" title={h.lastError}>Error</span> : <span className="chip ok">OK</span>}</td></tr>
              ); })}
              {w.crm && <tr><td>CRM · {w.crm.provider}<div className="xs mut">{w.crm.account}</div></td><td className="sm">{w.crm.lastSyncAt ? `synced ${ago(w.crm.lastSyncAt)}` : ''}</td><td>{w.crm.lastError ? <span className="chip bad" title={w.crm.lastError}>Error</span> : w.crm.paused ? <span className="chip">Paused</span> : <span className="chip ok">OK</span>}</td></tr>}
            </tbody></table>
          ) : <p className="empty">Nothing connected.</p>}
          {errs.map((e) => <pre key={e.name}>{e.name}: {e.error}</pre>)}
        </section>
      </div>

      <section className="card">
        <h2>Mailboxes</h2>
        {mbs.length ? <div className="tw"><table>
          <thead><tr><th>Mailbox</th><th>DNS</th><th className="r">Sent 14d</th><th className="r">Bounced</th><th className="r">Opt-outs</th><th>Status</th><th /></tr></thead>
          <tbody>{mbs.map((m) => {
            const s = mstats.find((x) => x.mb === m.id) ?? { sent: 0, bounced: 0, optout: 0 };
            return (
              <tr key={m.id}>
                <td>{m.email}<div className="xs mut">{m.provider} · warming since {day(m.warmupStartedAt)}</div></td>
                <td className="sm">{m.dns ? (['spf', 'dkim', 'dmarc'] as const).map((k) => <span key={k} className={`chip ${m.dns![k] ? 'ok' : 'bad'}`} style={{ marginRight: 4 }}>{k.toUpperCase()}</span>) : 'not checked'}</td>
                <td className="r num">{s.sent}</td>
                <td className="r num">{s.bounced}{s.sent ? ` (${pct(s.bounced / s.sent)})` : ''}</td>
                <td className="r num">{s.optout}</td>
                <td>{m.status === 'active' ? <span className="chip ok">Sending</span> : <span className="chip bad" title={m.lastError ?? ''}>Paused</span>}{m.lastError && <div className="xs mut" style={{ maxWidth: 320 }}>{m.lastError}</div>}</td>
                <td>{m.status === 'active'
                  ? <form action={pauseMailbox}><input type="hidden" name="id" value={m.id} />{back}<Confirm msg={`Pause ${m.email}?`} className="btn s d">Pause</Confirm></form>
                  : <form action={unpauseMailbox}><input type="hidden" name="id" value={m.id} />{back}<button className="btn s">Unpause</button></form>}</td>
              </tr>
            );
          })}</tbody>
        </table></div> : <p className="empty">No mailboxes connected.</p>}
      </section>

      <section className="card">
        <h2>Why companies were ranked or rejected</h2>
        <div className="row wrap sm" style={{ gap: 6, marginBottom: 10 }}>
          <span className="mut">Learned weights:</span>
          {Object.keys(tuning).length ? Object.entries(tuning).sort((a, b) => b[1] - a[1]).map(([k, v]) => <span key={k} className={`chip ${v > 1 ? 'ok' : v < 1 ? 'warn' : ''}`}>{k} ×{v.toFixed(2)}</span>) : <span className="mut">none yet</span>}
          {(w.prefs?.boosted ?? []).map((b) => <span key={b} className="chip acc">boosted {b}</span>)}
          {(w.prefs?.unwatched ?? []).map((b) => <span key={b} className="chip">off: {b}</span>)}
          {w.prefs?.tuning?.tunedAt && <span className="mut">· tuned {ago(w.prefs.tuning.tunedAt)}</span>}
        </div>
        <div className="tw"><table>
          <thead><tr><th>Ranked</th><th className="r">Score</th><th>Route</th><th>Signal</th><th>Status</th><th>Released</th></tr></thead>
          <tbody>{opps.map(({ o, c: name, d, s }) => (
            <tr key={o.id}><td className="b">{name}<div className="xs mut">{d}</div></td><td className="r num b">{o.score}</td><td className="sm">{o.promotedBy ?? '—'}{o.combo ? ` · ${o.combo}` : ''} · {o.activeSignals} signals</td><td className="sm"><span className="ell">{s ?? '—'}</span></td><td><span className="chip">{o.status}</span></td><td className="sm">{o.releasedOn ?? 'waiting'}</td></tr>
          ))}</tbody>
        </table></div>
        {!opps.length && <p className="empty">Nothing ranked yet.</p>}
        <hr />
        <p className="sm" style={{ margin: '0 0 6px' }}><b>Rejected as not a fit</b> <span className="mut">· {pending.n} still waiting for a fit check</span></p>
        {rejected.length ? <table><tbody>{rejected.map((r) => <tr key={r.id}><td className="b" style={{ width: 220 }}>{r.name}<div className="xs mut">{r.domain}</div></td><td className="sm">{r.fitReasons ?? '—'}</td><td className="sm" style={{ whiteSpace: 'nowrap' }}>{ago(r.fitCheckedAt)}</td></tr>)}</tbody></table> : <p className="empty">None rejected.</p>}
      </section>

      <div className="grid">
        <section className="card">
          <h2>Founder notes</h2>
          <form action={addNote} className="col" style={{ gap: 8 }}>{hidden}<textarea name="body" placeholder="Only you see these" aria-label="Note" /><button className="btn" style={{ alignSelf: 'flex-end' }}>Add note</button></form>
          {notes.map((n) => <div key={n.id} className="sm" style={{ marginTop: 10 }}><div className="xs mut">{day(n.createdAt)} · {n.admin}</div>{n.body}</div>)}
        </section>
        <section className="card">
          <h2>Admin actions on this workspace</h2>
          {log.length ? <table><tbody>{log.map((l) => <tr key={l.id}><td className="sm" style={{ whiteSpace: 'nowrap' }}>{ago(l.at)}</td><td className="sm b">{l.action}</td><td className="xs mut">{l.after ? JSON.stringify(l.after).slice(0, 90) : ''}</td></tr>)}</tbody></table> : <p className="empty">None yet.</p>}
          <Link href={`/audit?ws=${id}`} className="xs mut">Full log →</Link>
        </section>
      </div>
    </>
  );
}
