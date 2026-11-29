'use client';
import { useEffect, useRef, useState } from 'react';

/**
 * Teaser page: a redacted feed of the moments Frithly spots. You see what happened, never who.
 * The only motion: lines arrive once on load, and a redaction scrambles when you point at it.
 */
const FEED: { who: number; what: string; when: string; fresh?: boolean }[] = [
  { who: 9, what: 'just posted its first SDR role', when: '2 hours ago', fresh: true },
  { who: 6, what: 'raised a Series A this morning', when: '5 hours ago', fresh: true },
  { who: 11, what: 'has had an AE role open for 61 days', when: 'today' },
  { who: 7, what: 'announced a new VP of Sales', when: 'yesterday' },
  { who: 10, what: 'quietly dropped its old email tool', when: '2 days ago' },
  { who: 5, what: 'put a status page and SSO live overnight', when: '3 days ago' },
];
const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function Redaction({ len }: { len: number }) {
  const [text, setText] = useState<string | null>(null);
  const t = useRef<ReturnType<typeof setInterval>>(undefined);
  const scramble = () => {
    if (t.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let n = 0;
    t.current = setInterval(() => {
      n++;
      setText(Array.from({ length: len }, () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)]).join(''));
      if (n > 9) { clearInterval(t.current); t.current = undefined; setText(null); }
    }, 55);
  };
  useEffect(() => () => clearInterval(t.current), []);
  return (
    <span className="tz-red" tabIndex={0} onMouseEnter={scramble} onFocus={scramble} aria-label="Company name hidden" style={{ ['--w' as string]: `${len}ch` }}>
      <span aria-hidden="true">{text ?? ' '.repeat(len)}</span>
    </span>
  );
}

export function Teaser() {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const [msg, setMsg] = useState('');
  const join = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setState('sending');
    const fd = new FormData(e.currentTarget);
    try {
      const r = await fetch('/api/waitlist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, company: fd.get('company') }) });
      const d = (await r.json()) as { ok?: boolean; error?: string };
      if (d.ok) { setState('done'); setMsg(email); } else { setState('error'); setMsg(d.error ?? 'That didn’t go through. Try again in a minute.'); }
    } catch {
      setState('error'); setMsg('That didn’t go through. Check your connection and try again.');
    }
  };

  return (
    <div className="tz">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wdth,wght@12..96,75..100,400..800&family=Instrument+Sans:wght@400;500;600&display=swap" rel="stylesheet" />
      <style>{CSS}</style>

      <header className="tz-top">
        <span className="tz-logo"><img src="/logo.png" alt="" width={28} height={28} />Frithly</span>
        <a className="tz-link" href="#join">Join the waitlist</a>
      </header>

      <main className="tz-main">
        <p className="tz-lead">Right now, somewhere:</p>
        <ol className="tz-feed" aria-label="Examples of moments Frithly spots">
          {FEED.map((f, i) => (
            <li key={i} style={{ ['--i' as string]: i }}>
              <span className="tz-line"><Redaction len={f.who} /> {f.what}.</span>
              <span className={`tz-when ${f.fresh ? 'fresh' : ''}`}>{f.when}</span>
            </li>
          ))}
        </ol>
        <p className="tz-note">Examples of what Frithly watches for. Names stay hidden until you’re in.</p>

        <h1 className="tz-h1">One of these companies needs you this week.</h1>
        <p className="tz-body">
          Frithly watches hiring, funding and the quiet changes companies make on their sites and stacks. Each morning it tells you
          which ones are worth a message, who to write to, and what to say. Nothing goes out until you approve it.
        </p>

        <section id="join" className="tz-join" aria-labelledby="join-h">
          <h2 id="join-h" className="tz-h2">{state === 'done' ? 'You’re on the list.' : 'Get in before everyone else does.'}</h2>
          {state === 'done' ? (
            <p className="tz-body">We’ll email <strong>{msg}</strong> when your spot opens. We’re letting teams in a few at a time.</p>
          ) : (
            <>
              <p className="tz-body">We’re opening in small batches. People on the list get the first spots and the launch price.</p>
              <form className="tz-form" onSubmit={join}>
                <label className="tz-sr" htmlFor="tz-email">Work email</label>
                <input id="tz-email" type="email" required autoComplete="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                {/* honeypot: real people never see or fill this */}
                <input className="tz-hp" name="company" tabIndex={-1} autoComplete="off" aria-hidden="true" />
                <button disabled={state === 'sending'}>{state === 'sending' ? 'Joining…' : 'Join the waitlist'}</button>
              </form>
              {state === 'error' && <p className="tz-err" role="alert">{msg}</p>}
            </>
          )}
        </section>
      </main>

      <footer className="tz-foot">
        <span>© {new Date().getFullYear()} Frithly, Bengaluru</span>
        <a href="/privacy">Privacy</a>
        <a href="mailto:hello@frithly.com">hello@frithly.com</a>
      </footer>
    </div>
  );
}

const CSS = `
.tz{--paper:#F4F2FA;--ink:#1B1530;--ink2:#4A4362;--mut:#6E6787;--violet:#6C47FF;--violet2:#5631EE;--peach:#C8551C;--bar:#1B1530;--line:#E2DEEE;
  min-height:100vh;background:var(--paper);color:var(--ink);font:17px/1.6 'Instrument Sans',system-ui,sans-serif;display:flex;flex-direction:column}
.tz *{box-sizing:border-box}
.tz-top{display:flex;align-items:center;justify-content:space-between;padding:28px clamp(20px,6vw,72px)}
.tz-logo{display:flex;align-items:center;gap:10px;font:700 20px 'Bricolage Grotesque',sans-serif;letter-spacing:-.01em}
.tz-logo img{border-radius:8px;background:#fff}
.tz-link{color:var(--ink);font-weight:600;text-decoration:underline;text-decoration-thickness:1.5px;text-underline-offset:4px}
.tz-link:hover{color:var(--violet)}
.tz-main{flex:1;width:100%;max-width:960px;padding:clamp(16px,4vh,48px) clamp(20px,6vw,72px) 64px}
.tz-lead{font:500 18px 'Bricolage Grotesque',sans-serif;color:var(--mut);margin:0 0 18px}
.tz-feed{list-style:none;margin:0;padding:0;font-family:'Bricolage Grotesque',sans-serif;font-variation-settings:'wdth' 88}
.tz-feed li{display:flex;align-items:baseline;justify-content:space-between;gap:24px;padding:7px 0;font-size:clamp(22px,3vw,34px);line-height:1.2;font-weight:600;letter-spacing:-.015em;
  opacity:0;transform:translateY(6px);animation:tz-in .5s cubic-bezier(.2,.7,.2,1) forwards;animation-delay:calc(var(--i) * 260ms + 150ms)}
.tz-line{min-width:0}
.tz-when{flex:none;font:500 15px 'Instrument Sans',sans-serif;color:var(--mut);letter-spacing:0;white-space:nowrap}
.tz-when.fresh{color:var(--peach)}
.tz-red{display:inline-block;width:var(--w);background:var(--bar);color:#F4F2FA;border-radius:3px;vertical-align:-.08em;height:.92em;line-height:.92em;
  overflow:hidden;white-space:pre;font-family:'Bricolage Grotesque',sans-serif;font-size:.86em;letter-spacing:.06em;text-align:center;cursor:help;outline-offset:4px}
.tz-red:focus-visible{outline:2px solid var(--violet)}
.tz-note{margin:14px 0 0;color:var(--mut);font-size:14px}
.tz-h1{font:800 clamp(40px,6.4vw,84px)/1 'Bricolage Grotesque',sans-serif;font-variation-settings:'wdth' 92,'opsz' 96;letter-spacing:-.022em;margin:clamp(40px,7vh,72px) 0 20px;max-width:14ch;text-wrap:balance}
.tz-body{max-width:58ch;color:var(--ink2);margin:0}
.tz-join{margin-top:56px;padding-top:32px;border-top:1px solid var(--line);max-width:620px}
.tz-h2{font:700 clamp(24px,3vw,30px)/1.15 'Bricolage Grotesque',sans-serif;letter-spacing:-.02em;margin:0 0 8px}
.tz-form{display:flex;gap:10px;margin-top:20px;flex-wrap:wrap}
.tz-form input[type=email]{flex:1 1 260px;min-width:0;font:inherit;font-size:17px;color:var(--ink);background:#fff;border:1.5px solid var(--line);border-radius:12px;padding:14px 16px;outline:none}
.tz-form input[type=email]:focus{border-color:var(--violet);box-shadow:0 0 0 4px rgba(108,71,255,.15)}
.tz-form button{font:600 17px 'Instrument Sans',sans-serif;background:var(--violet);color:#fff;border:0;border-radius:12px;padding:14px 22px;cursor:pointer}
.tz-form button:hover{background:var(--violet2)}.tz-form button:disabled{opacity:.6;cursor:wait}
.tz-form button:focus-visible,.tz-link:focus-visible,.tz-foot a:focus-visible{outline:2px solid var(--violet);outline-offset:3px}
.tz-err{color:#A3174A;margin:10px 0 0;font-size:15px}
.tz-hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}
.tz-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.tz-foot{display:flex;gap:20px;flex-wrap:wrap;padding:24px clamp(20px,6vw,72px) 32px;color:var(--mut);font-size:14px}
.tz-foot a{color:var(--mut)}.tz-foot a:hover{color:var(--ink)}
@keyframes tz-in{to{opacity:1;transform:none}}
@media (max-width:640px){.tz-feed li{flex-direction:column;gap:2px;padding:12px 0}.tz-when{font-size:14px}}
@media (prefers-reduced-motion:reduce){.tz-feed li{animation:none;opacity:1;transform:none}}
`;
