import { KEY_CATALOG, type KeyDef } from '@frithly/core';
import { appSecrets, db } from '@/lib/db';
import { openKeys } from '@/lib/auth';
import { ago } from '@/lib/fmt';
import { Flash } from '@/components/flash';
import { Confirm } from '@/components/nav';
import { removeKey, saveKeys, unlockKeysAction } from '../../actions';

export const dynamic = 'force-dynamic';
const APP: Record<string, string> = { web: 'frithly.com', worker: 'worker', admin: 'admin' };

/** API keys and settings for every app. Opening this page always needs a fresh code from your authenticator app. */
export default async function Keys({ searchParams }: { searchParams: Promise<{ msg?: string; e?: string }> }) {
  const { msg, e } = await searchParams;
  const nonce = await openKeys();

  if (!nonce) return (
    <>
      <h1>Keys</h1>
      <form action={unlockKeysAction} className="card col" style={{ gap: 12, maxWidth: 420 }}>
        <h2>Enter your authenticator code</h2>
        <p className="sm mut" style={{ margin: 0 }}>Keys asks for a fresh 6-digit code every time you open it. Five wrong codes sign you out.</p>
        {e && <div className="chip bad" role="alert" style={{ whiteSpace: 'normal', borderRadius: 8, padding: '6px 10px' }}>{e}</div>}
        {msg && <div className="chip warn" style={{ whiteSpace: 'normal', borderRadius: 8, padding: '6px 10px' }}>{msg}</div>}
        <label className="f">Code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required autoFocus /></label>
        <button className="btn p">Open Keys</button>
      </form>
    </>
  );

  const rows = new Map((await db.select().from(appSecrets)).map((r) => [r.name, r]));
  const groups = [...new Set(KEY_CATALOG.map((k) => k.group))];
  const tokenField = <input type="hidden" name="nonce" value={nonce} />;
  const row = (k: KeyDef) => {
    const r = rows.get(k.name);
    return (
      <tr key={k.name}>
        <td style={{ minWidth: 180 }}><b className="sm">{k.label}</b><div className="xs mut">{k.name}</div></td>
        <td className="xs mut" style={{ whiteSpace: 'nowrap' }}>{k.apps.map((a) => APP[a]).join(', ')}</td>
        <td className="sm" style={{ minWidth: 170 }}>{r ? <><span className="chip ok">Set</span> <span className="num">{r.preview}</span><div className="xs mut">{ago(r.updatedAt)} · {r.updatedBy}</div></> : <span className="xs mut">Not set here (the server setting applies, if any)</span>}</td>
        <td style={{ width: '34%' }}><input name={k.name} form={`g-${k.group}`} type={k.secret ? 'password' : 'text'} autoComplete="off" placeholder={r ? 'New value to replace' : k.hint ? `e.g. ${k.hint}` : ''} style={{ width: '100%' }} aria-label={k.label} /></td>
        <td>{r && <form action={removeKey}>{tokenField}<input type="hidden" name="name" value={k.name} /><Confirm msg={`Remove ${k.name}? Apps fall back to their server setting.`} className="btn s d">Remove</Confirm></form>}</td>
      </tr>
    );
  };

  return (
    <>
      <div className="row wrap"><h1>Keys</h1><span className="chip ok">Opened with a fresh code</span><span className="xs mut ml">Leaving this page closes it. Saves work for 10 minutes.</span></div>
      <Flash msg={msg} />
      <p className="sm mut" style={{ margin: 0 }}>Stored encrypted. A key set here replaces the server’s value in every app within a minute; removing it goes back to the server’s. Only the last 4 characters of a secret are ever shown. DATABASE_URL, ENCRYPTION_KEY and your admin sign-in stay in server settings, because they’re needed before this list can be read.</p>
      {groups.map((g) => (
        <section className="card" key={g}>
          <div className="row" style={{ marginBottom: 8 }}><h2>{g}</h2>
            <form id={`g-${g}`} action={saveKeys} className="ml">{tokenField}<button className="btn p s">Save {g.split(' ')[0].toLowerCase()} keys</button></form>
          </div>
          <div className="tw"><table>
            <thead><tr><th>Key</th><th>Used by</th><th>Now</th><th>New value</th><th /></tr></thead>
            <tbody>{KEY_CATALOG.filter((k) => k.group === g).map(row)}</tbody>
          </table></div>
        </section>
      ))}
    </>
  );
}
