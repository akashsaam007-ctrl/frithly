'use client';
import { useEffect, useRef, useState } from 'react';

/**
 * Radar teaser. A sweep passes over thousands of companies; most blips fade,
 * a few lock with crosshairs and a hidden name tag. The counter tells how many this sweep.
 */
const BG = '#0F1A2E', SKY = '143,211,255', PEACH = '#FFB27D', TEXT = '#EAF2FF';

function Radar({ onLock }: { onLock: (n: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const lockRef = useRef(onLock);
  lockRef.current = onLock;

  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext('2d')!;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    type Blip = { a: number; d: number; x: number; y: number; hit: number; hot: boolean; lock: number; tag: number };
    let w = 0, h = 0, C = { x: 0, y: 0 }, R = 0, blips: Blip[] = [], raf = 0, prev = 0, count = 0;
    const t0 = performance.now();

    const build = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = cv.clientWidth; h = cv.clientHeight;
      cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const narrow = w < 820;
      C = narrow ? { x: w / 2, y: h * 0.68 } : { x: w * 0.64, y: h / 2 };
      R = narrow ? Math.min(w * 0.6, h * 0.36) : Math.min(h * 0.44, w * 0.3);
      const n = Math.round(Math.min(320, 120 + R));
      blips = Array.from({ length: n }, () => {
        const a = Math.random() * Math.PI * 2, d = R * 0.08 + Math.sqrt(Math.random()) * R * 0.9;
        return { a, d, x: C.x + Math.cos(a) * d, y: C.y + Math.sin(a) * d, hit: -99, hot: Math.random() < 0.028, lock: 0, tag: 40 + Math.random() * 40 };
      });
      count = 0;
    };

    const frame = (now: number) => {
      const t = (now - t0) / 1000;
      const sw = still ? 4.6 : (t * 0.9) % (Math.PI * 2);
      if (sw < prev) { count = 0; for (const b of blips) { b.lock = 0; b.hot = Math.random() < 0.028; } lockRef.current(0); }

      ctx.fillStyle = BG; ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = `rgba(${SKY},.12)`; ctx.lineWidth = 1;
      for (let i = 1; i <= 4; i++) { ctx.beginPath(); ctx.arc(C.x, C.y, (R * i) / 4, 0, 7); ctx.stroke(); }
      ctx.beginPath(); ctx.moveTo(C.x - R, C.y); ctx.lineTo(C.x + R, C.y); ctx.moveTo(C.x, C.y - R); ctx.lineTo(C.x, C.y + R); ctx.stroke();

      if (!still) for (let i = 0; i < 40; i++) {
        const a = sw - i * 0.02;
        ctx.strokeStyle = `rgba(${SKY},${0.25 * (1 - i / 40)})`;
        ctx.beginPath(); ctx.moveTo(C.x, C.y); ctx.lineTo(C.x + Math.cos(a) * R, C.y + Math.sin(a) * R); ctx.stroke();
      }

      for (const b of blips) {
        const ba = b.a;
        if (!still && ba > prev && ba <= sw) {
          b.hit = t;
          if (b.hot && !b.lock) { b.lock = t; count++; lockRef.current(count); }
        }
        if (b.lock || (still && b.hot)) {
          const k = still ? 1 : Math.min(1, (t - b.lock) / 0.4), s = 14 - k * 4;
          ctx.strokeStyle = PEACH; ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(b.x, b.y, s, 0, 7); ctx.stroke();
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            ctx.beginPath(); ctx.moveTo(b.x + dx * (s + 3), b.y + dy * (s + 3)); ctx.lineTo(b.x + dx * (s + 9), b.y + dy * (s + 9)); ctx.stroke();
          }
          ctx.fillStyle = PEACH; ctx.beginPath(); ctx.arc(b.x, b.y, 3, 0, 7); ctx.fill();
          ctx.fillStyle = `rgba(234,242,255,${0.9 * k})`;
          const tx = b.x + 22 + b.tag > w - 8 ? b.x - 22 - b.tag : b.x + 22;
          ctx.beginPath(); ctx.roundRect(tx, b.y - 4, b.tag, 8, 2); ctx.fill();
        } else {
          const a = Math.max(0, 1 - (t - b.hit) / 2.4);
          ctx.fillStyle = `rgba(${SKY},${0.12 + a * 0.8})`;
          ctx.beginPath(); ctx.arc(b.x, b.y, 1.6 + a, 0, 7); ctx.fill();
        }
      }
      prev = sw;
      if (!still) raf = requestAnimationFrame(frame);
    };

    build();
    if (still) lockRef.current(blips.filter((b) => b.hot).length);
    raf = requestAnimationFrame(frame);
    const onResize = () => { build(); prev = 0; if (still) raf = requestAnimationFrame(frame); };
    window.addEventListener('resize', onResize);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); };
  }, []);

  return <canvas ref={ref} className="tz-field" aria-hidden="true" />;
}

export function Teaser() {
  const [locked, setLocked] = useState(0);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const [msg, setMsg] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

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
      <link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,500..900&family=Inter:wght@400;500;600&display=swap" rel="stylesheet" />
      <style>{CSS}</style>
      <Radar onLock={setLocked} />

      <main className="tz-copy">
        <h1 className="tz-word">Frithly</h1>
        <p className="tz-line">Thousands of companies. A few are moving. We see which.</p>
        <div className="tz-act">
          {state === 'done' ? (
            <p className="tz-done" role="status">You’re on the list. We’ll write to {msg}.</p>
          ) : !open ? (
            <button className="tz-btn" onClick={() => setOpen(true)}>Get early access</button>
          ) : (
            <form className="tz-form" onSubmit={join}>
              <label className="tz-sr" htmlFor="tz-email">Work email</label>
              <input ref={input} id="tz-email" type="email" required autoComplete="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
              <input className="tz-hp" name="company" tabIndex={-1} autoComplete="off" aria-hidden="true" />
              <button className="tz-btn" disabled={state === 'sending'}>{state === 'sending' ? 'Joining…' : 'Join'}</button>
            </form>
          )}
          {state === 'error' && <p className="tz-err" role="alert">{msg}</p>}
        </div>
      </main>

      <p className="tz-count" aria-live="off">Locked this sweep: <b>{locked}</b></p>
      <footer className="tz-foot">
        <span>Bengaluru, 2026</span>
        <a href="mailto:hello@frithly.com">hello@frithly.com</a>
        <a href="/privacy">Privacy</a>
      </footer>
    </div>
  );
}

const CSS = `
.tz{position:fixed;inset:0;background:${BG};color:${TEXT};font:16px/1.5 Inter,system-ui,sans-serif;overflow:hidden}
.tz *{box-sizing:border-box}
.tz-field{position:absolute;inset:0;width:100%;height:100%;display:block}
.tz-copy{position:absolute;left:clamp(24px,6vw,96px);top:50%;transform:translateY(-50%);width:min(380px,30vw);display:flex;flex-direction:column;gap:18px}
.tz-word{margin:0;font:900 clamp(56px,6.4vw,92px)/1 Archivo,sans-serif;font-stretch:112%;letter-spacing:-.02em;opacity:0;animation:tz-up 1.2s .4s forwards}
.tz-line{margin:0;font-size:clamp(17px,1.5vw,20px);line-height:1.45;color:rgba(234,242,255,.72);opacity:0;animation:tz-up 1s 1.4s forwards}
.tz-act{margin-top:8px;min-height:56px;opacity:0;animation:tz-up 1s 2s forwards}
.tz-btn{font:600 16px Inter,sans-serif;color:${BG};background:${TEXT};border:0;border-radius:999px;padding:14px 26px;min-height:48px;cursor:pointer;transition:background .2s}
.tz-btn:hover{background:#fff}.tz-btn:disabled{opacity:.6;cursor:wait}
.tz-btn:focus-visible,.tz-form input:focus-visible,.tz-foot a:focus-visible{outline:2px solid ${PEACH};outline-offset:3px}
.tz-form{display:flex;gap:8px;background:rgba(234,242,255,.08);border:1px solid rgba(234,242,255,.2);border-radius:999px;padding:6px;width:min(420px,88vw);animation:tz-open .35s cubic-bezier(.2,.7,.2,1)}
.tz-form input[type=email]{flex:1;min-width:0;background:transparent;border:0;color:${TEXT};font:inherit;font-size:16px;padding:8px 14px;outline:none}
.tz-form input::placeholder{color:rgba(234,242,255,.45)}
.tz-form .tz-btn{padding:10px 20px;min-height:44px}
.tz-done{margin:0;color:${PEACH};font-weight:500}
.tz-err{margin:10px 0 0;color:${PEACH};font-size:14px}
.tz-hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}
.tz-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.tz-count{position:absolute;right:clamp(24px,6vw,96px);bottom:54px;margin:0;font-size:14px;color:rgba(234,242,255,.55)}
.tz-count b{color:${PEACH};font-weight:600}
.tz-foot{position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:center;gap:22px;flex-wrap:wrap;padding:18px;font-size:13px;color:rgba(234,242,255,.45)}
.tz-foot a{color:inherit;text-decoration:none}.tz-foot a:hover{color:${TEXT}}
@media (max-width:819px){
  .tz-copy{left:50%;top:clamp(40px,9vh,90px);transform:translateX(-50%);width:min(88vw,420px);align-items:center;text-align:center;gap:14px}
  .tz-count{right:0;left:0;text-align:center;bottom:50px}
}
@keyframes tz-up{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes tz-open{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.tz-word,.tz-line,.tz-act{animation:none;opacity:1}.tz-form{animation:none}}
`;
