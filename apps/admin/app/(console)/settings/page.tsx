import { DEFAULT_COSTS, type EmailRules, type Flag, type UnitCosts } from '@frithly/core';
import { db, inArray, workspaces } from '@/lib/db';
import type { RealCosts } from '@/lib/data';
import { ago } from '@/lib/fmt';
import { getSetting } from '@/lib/settings';
import { Flash } from '@/components/flash';
import { Confirm } from '@/components/nav';
import { flagAction, setAiCaps, setCosts, setEmailRules, testAlert } from '../../actions';
import { DEFAULT_AI_CAPS } from '@/lib/db';

export default async function Settings({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const [alerted, rules, flags, unit, real, names, caps] = await Promise.all([
    getSetting<Record<string, string>>('alerted', {}),
    getSetting<EmailRules>('emailRules', {}),
    getSetting<Record<string, Flag>>('flags', {}),
    getSetting<UnitCosts>('costs', DEFAULT_COSTS),
    getSetting<RealCosts | null>('realCosts', null),
    db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).limit(2000),
    getSetting<typeof DEFAULT_AI_CAPS>('aiCaps', DEFAULT_AI_CAPS),
  ]);
  const flagWs = Object.values(flags).flatMap((f) => f.workspaces ?? []);
  const wsName = new Map((flagWs.length ? await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, flagWs)) : []).map((w) => [w.id, w.name]));
  const open = Object.entries(alerted).filter(([k]) => !/:\d{4}-\d{2}-\d{2}/.test(k));
  const hidden = (k: string, v: string) => <input type="hidden" name={k} value={v} />;

  return (
    <>
      <h1>Settings</h1>
      <Flash msg={msg} />
      <div className="grid">
        <section className="card stack">
          <h2>Alerts</h2>
          <p className="sm" style={{ margin: 0 }}>Urgent problems go to Slack and email once (again only if it breaks again after a fix). A digest arrives at 8:30 IST every morning, and the report every Monday at 8:45 IST.</p>
          <dl className="kv">
            <dt>Open problems</dt><dd>{open.length ? `${open.length} alerted, not fixed yet` : 'none'}</dd>
            {open.slice(0, 5).flatMap(([k, at]) => [<dt key={`${k}t`} className="xs">{ago(at)}</dt>, <dd key={k} className="xs mut">{k}</dd>])}
          </dl>
          <form action={testAlert}><button className="btn">Send a test alert</button></form>
          <p className="xs mut" style={{ margin: 0 }}>Set the Slack webhook, alert email and heartbeat URL in <a href="/keys">Keys</a>. ADMIN_URL (links in alerts) stays in the worker’s server settings.</p>
        </section>

        <section className="card">
          <h2>Email rules</h2>
          <form action={setEmailRules} className="col" style={{ gap: 10 }}>
            <label className="f">Blocked words and phrases (one per line or comma separated)<textarea name="banned" rows={5} defaultValue={(rules.banned ?? []).join('\n')} placeholder={'circle back\nquick question\nboost'} /></label>
            <div className="row wrap" style={{ gap: 12 }}>
              <label className="f">First email word limit<input name="maxWords" type="number" min="30" max="200" defaultValue={rules.maxWords ?? 80} /></label>
              <label className="f">For founders and execs<input name="execMaxWords" type="number" min="30" max="200" defaultValue={rules.execMaxWords ?? 60} /></label>
            </div>
            <div className="row"><span className="xs mut f1">On top of the built-in checks. The AI writer avoids these words, and a draft with one can’t be sent until it’s reworded. Applies right away, no deploy.</span><Confirm msg="Change the email rules for every customer?" className="btn p">Save rules</Confirm></div>
          </form>
        </section>

        <section className="card stack">
          <h2>Feature flags</h2>
          {Object.keys(flags).length ? Object.entries(flags).map(([name, f]) => (
            <div key={name} style={{ borderTop: '1px solid var(--line2)', paddingTop: 10 }}>
              <div className="row wrap"><b>{name}</b>{f.note && <span className="xs mut">{f.note}</span>}
                <form action={flagAction} className="ml">{hidden('name', name)}{hidden('op', 'all')}<button className={`btn s${f.all ? ' p' : ''}`}>{f.all ? 'On for everyone' : 'Turn on for everyone'}</button></form>
                <form action={flagAction}>{hidden('name', name)}{hidden('op', 'delete')}<Confirm msg={`Delete flag ${name}?`} className="btn s d">Delete</Confirm></form>
              </div>
              <div className="row wrap g6" style={{ marginTop: 6 }}>
                {(f.workspaces ?? []).map((w) => <form key={w} action={flagAction}>{hidden('name', name)}{hidden('op', 'remove')}{hidden('ws', w)}<button className="chip acc" title="Remove" style={{ border: 0, cursor: 'pointer' }}>{wsName.get(w) ?? w.slice(0, 8)} ×</button></form>)}
                <form action={flagAction} className="row g6">{hidden('name', name)}{hidden('op', 'add')}<input name="ws" list="ws-names" placeholder="Workspace name" aria-label="Add workspace" style={{ width: 170 }} /><button className="btn s">Add</button></form>
              </div>
            </div>
          )) : <p className="empty">No flags yet.</p>}
          <form action={flagAction} className="row wrap">{hidden('op', 'create')}<input name="name" placeholder="flag-name" aria-label="Flag name" /><input name="note" placeholder="What it turns on" className="f1" aria-label="Note" /><button className="btn">Create flag</button></form>
          <p className="xs mut" style={{ margin: 0 }}>In code: <code>ctx.flags.includes(&apos;flag-name&apos;)</code> in the app, or <code>flagOn(flags, &apos;flag-name&apos;, ws.id)</code> on the server.</p>
          <datalist id="ws-names">{names.map((w) => <option key={w.id} value={w.name} />)}</datalist>
        </section>

        <section className="card stack">
          <h2>AI spend limits</h2>
          <form action={setAiCaps} className="col" style={{ gap: 10 }}>
            <div className="row wrap" style={{ gap: 12 }}>
              <label className="f">AI calls a day, per workspace<input name="perWorkspace" type="number" min="50" defaultValue={caps.perWorkspace} style={{ width: 120 }} /></label>
              <label className="f">AI calls a day, all together<input name="total" type="number" min="500" defaultValue={caps.total} style={{ width: 120 }} /></label>
            </div>
            <div className="row"><span className="xs mut f1">Over a limit, AI work stops until midnight UTC and you get an alert, so a stuck loop or an abusive account can’t drain your Anthropic balance. A Scale workspace normally uses a few hundred a day.</span><Confirm msg="Change the AI limits?" className="btn">Save</Confirm></div>
          </form>
        </section>

        <section className="card stack">
          <h2>Costs</h2>
          <dl className="kv">
            <dt>Anthropic</dt><dd>{real?.anthropicAt ? `$${(real.anthropicUsd ?? 0).toFixed(2)} this month · checked ${ago(real.anthropicAt)}` : 'not connected'}</dd>
            <dt>LeadMagic</dt><dd>{real?.lmAt ? `${Math.round(real.lmUsed ?? 0).toLocaleString()} credits used this month · ${Math.round(real.lmBalance ?? 0).toLocaleString()} left · checked ${ago(real.lmAt)}` : 'not connected'}</dd>
          </dl>
          {real?.error && <p className="xs" style={{ color: 'var(--bad)', margin: 0 }}>Last check failed: {real.error}</p>}
          <form action={setCosts} className="col" style={{ gap: 10 }}>
            <div className="row wrap" style={{ gap: 12 }}>
              <label className="f">One LeadMagic credit<input name="leadmagicCredit" type="number" step="0.0001" min="0" defaultValue={unit.leadmagicCredit ?? DEFAULT_COSTS.leadmagicCredit} /></label>
              <label className="f">AI email draft<input name="aiDraft" type="number" step="0.001" min="0" defaultValue={unit.aiDraft} /></label>
              <label className="f">Paid email lookup<input name="emailLookup" type="number" step="0.001" min="0" defaultValue={unit.emailLookup} /></label>
              <label className="f">Phone found<input name="phoneFound" type="number" step="0.01" min="0" defaultValue={unit.phoneFound} /></label>
              <label className="f">Fit check<input name="fitCheck" type="number" step="0.001" min="0" defaultValue={unit.fitCheck} /></label>
            </div>
            <div className="row"><span className="xs mut f1">LeadMagic credit = your plan price ÷ its credits. The other four are only used until real costs are connected.</span><button className="btn">Save</button></div>
          </form>
          <p className="xs mut" style={{ margin: 0 }}>Real costs connect when the Anthropic admin key and the LeadMagic key are set in <a href="/keys">Keys</a>; they’re checked every 6 hours.</p>
        </section>
      </div>
    </>
  );
}
