const fs=require('fs');
const H='Find B2B companies with a reason to buy this week.';
const SUB='Describe your buyer once. Each morning Frithly brings companies that just said something that makes them a fit, in their own words, with the decision maker and a checked email.';
const nav=(c)=>`<nav class="nav"><a class="brand"><img src="logo.png" alt=""><span>Frithly</span></a><div class="links"><a>How it works</a><a>Compare</a><a>Pricing</a><a>Help</a></div><div class="right"><a>Sign in</a><a class="btn">Start free trial</a></div></nav>`;
const input=`<form class="ask"><label>Describe your buyer</label><div class="row"><input value="US logistics firms, 20 to 100 staff, hiring ops leads"><button class="btn" type="button">Find companies</button></div><div class="chips"><span>Try</span><b>Finance SaaS</b><b>DevTools</b><b>B2B agency</b></div></form>`;
const trial=`<p class="trial">14 day trial. 50 companies, 25 lookups, no card.</p>`;
const quote=`“We’re <mark>moving our dispatch off spreadsheets</mark> before peak season, and this hire owns it.”`;
const ex=`<span class="tag">Example data</span>`;
const card=`<div class="card">
 <div class="chead"><div><strong>Halden Freight</strong><small>Austin, TX · 42 staff</small></div>${ex}</div>
 <div class="sec"><small class="k">Why now, their words</small><p class="q">${quote}</p><small class="src">Careers page · 18 hours ago</small></div>
 <div class="sec two"><div><small class="k">Decision maker</small><p><strong>Dana Ruiz</strong>, Head of Operations</p><p class="mail">d••••@halden••••.com <em class="ok">✓ Checked</em></p></div></div>
 <div class="sec foot"><div><small class="k">First email</small><p><em class="ok">✓</em> Ready. 10 of 10 checks passed.</p></div><div class="acts"><a class="ghost">Not a fit</a><a class="btn">Approve</a></div></div>
</div>`;
const base=(v)=>`
*{box-sizing:border-box;margin:0}html,body{height:100%}
body{background:${v.bg};color:${v.ink};font:16px/1.55 ${v.body};-webkit-font-smoothing:antialiased}
a{cursor:pointer;color:inherit;text-decoration:none}
.nav{display:flex;align-items:center;gap:40px;padding:22px 72px}.brand{display:flex;align-items:center;gap:10px;font-weight:650;font-size:18px;letter-spacing:-.01em}.brand img{height:24px}
.links{display:flex;gap:28px;font-size:14.5px;color:${v.muted}}.right{margin-left:auto;display:flex;gap:22px;align-items:center;font-size:14.5px}
.btn{background:${v.acc};color:${v.accInk};padding:11px 18px;border-radius:${v.r};font-weight:600;font-size:14.5px;border:0;font-family:inherit;white-space:nowrap}
.ghost{padding:10px 16px;border:1px solid ${v.line};border-radius:${v.r};font-size:14px;color:${v.muted}}
h1{font:${v.hw} ${v.hs}/1.04 ${v.head};letter-spacing:${v.ls};color:${v.hink||v.ink};text-wrap:balance}
.sub{color:${v.muted};font-size:18px;max-width:34em;margin-top:22px}
.ask{margin-top:32px}.ask label{display:block;font-size:13px;font-weight:600;margin-bottom:8px}
.ask .row{display:flex;gap:8px;background:${v.surf};border:1px solid ${v.line};border-radius:calc(${v.r} + 4px);padding:6px}
.ask input{flex:1;border:0;background:none;font:inherit;color:${v.ink};padding:0 12px;outline:0}
.chips{display:flex;gap:8px;align-items:center;margin-top:12px;font-size:13px;color:${v.muted}}.chips b{font-weight:500;border:1px solid ${v.line};padding:4px 11px;border-radius:99px;color:${v.ink};background:${v.surf}}
.trial{font-size:13.5px;color:${v.muted};margin-top:18px}
mark{background:${v.mark};color:inherit;padding:0 2px;border-radius:3px}
.card{background:${v.surf};border:1px solid ${v.line};border-radius:calc(${v.r} + 6px);box-shadow:${v.shadow||'none'}}
.chead{display:flex;justify-content:space-between;align-items:flex-start;padding:20px 22px;border-bottom:1px solid ${v.line}}
.chead strong{display:block;font-size:17px}.chead small{color:${v.muted};font-size:13px}
.tag{font-size:11.5px;color:${v.muted};border:1px dashed ${v.line};padding:3px 8px;border-radius:99px;white-space:nowrap}
.sec{padding:18px 22px;border-bottom:1px solid ${v.line}}.sec:last-child{border:0}
.k{display:block;font-size:12px;color:${v.muted};margin-bottom:6px;font-weight:500}
.q{font-size:18px;line-height:1.5;${v.qfont?'font-family:'+v.qfont+';':''}}.src{color:${v.muted};font-size:12.5px;display:block;margin-top:8px}
.mail{color:${v.muted};font-size:14px;margin-top:2px}.ok{color:${v.ok};font-style:normal;font-weight:600}
.foot{display:flex;justify-content:space-between;align-items:center;gap:16px}.acts{display:flex;gap:8px}
`;
const pages={
'1-editorial-alabaster':{v:{bg:'#F8F7F4',surf:'#FFFFFF',line:'#E5E2DC',ink:'#141413',muted:'#52525B',acc:'#B45309',accInk:'#fff',ok:'#15803D',mark:'#FBE7C6',r:'8px',head:'Gelasio, serif',hw:'500',hs:'68px',ls:'-.02em',body:'Inter, sans-serif',qfont:'Gelasio, serif',shadow:'0 1px 0 #E5E2DC, 0 18px 40px -24px rgba(20,20,19,.18)'},
 html:`${nav()}<main style="display:grid;grid-template-columns:1.05fr .95fr;gap:72px;padding:64px 72px 0;align-items:center"><div><h1>${H}</h1><p class="sub">${SUB}</p>${input}${trial}</div>${card}</main>`},
'2-obsidian-ledger':{v:{bg:'#0B0C0E',surf:'#13161C',line:'#1F242E',ink:'#F4F5F7',muted:'#9CA3AF',acc:'#E5A93C',accInk:'#0B0C0E',ok:'#22C55E',mark:'rgba(229,169,60,.22)',r:'8px',head:'"Inter Display", Inter, sans-serif',hw:'600',hs:'64px',ls:'-.035em',body:'Inter, sans-serif'},
 css:`.c2{text-align:center;padding:72px 72px 0}.c2 h1{max-width:15em;margin:auto}.c2 .sub{margin:20px auto 0}.c2 .ask{max-width:760px;margin:32px auto 0;text-align:left}.c2 .chips{justify-content:flex-start}
 .strip{margin:48px 72px 0;display:grid;grid-template-columns:1fr 2fr 1.3fr 1.3fr;border:1px solid #1F242E;border-radius:12px;background:#13161C;text-align:left}
 .strip>div{padding:20px 22px;border-right:1px solid #1F242E}.strip>div:last-child{border:0}.mono{font-family:"DejaVu Sans Mono",monospace;font-size:12px;color:#6B7280}`,
 html:`${nav()}<main class="c2"><h1>${H}</h1><p class="sub">${SUB}</p>${input}</main>
 <div class="strip"><div><small class="k">Company</small><strong>Halden Freight</strong><p class="mono">Austin TX · 42 staff · 18h</p><p style="margin-top:10px">${ex}</p></div><div><small class="k">Why now, their words</small><p class="q">${quote}</p><p class="mono" style="margin-top:8px">careers page · source linked</p></div><div><small class="k">Decision maker</small><p><strong>Dana Ruiz</strong></p><p class="mail">Head of Operations</p><p class="mail">d••••@halden••••.com <em class="ok">✓</em></p></div><div><small class="k">First email</small><p><em class="ok">✓</em> 10 of 10 checks</p><p class="mail">Waiting for your approval</p><p style="margin-top:12px"><a class="btn">Approve</a></p></div></div>`},
'3-stone-forest':{v:{bg:'#F3F1EC',surf:'#FFFFFF',line:'#DCD8CE',ink:'#18181B',muted:'#57534E',acc:'#166534',accInk:'#fff',ok:'#166534',mark:'rgba(253,230,138,.7)',r:'6px',head:'"DM Sans", sans-serif',hw:'600',hs:'62px',ls:'-.03em',body:'"DM Sans", sans-serif'},
 css:`.stack{display:flex;flex-direction:column;gap:14px}.stack .card .sec{border:0}.top{padding:26px}.top .q{font-size:22px;line-height:1.45}.bot{display:grid;grid-template-columns:1fr 1fr}.bot>div{padding:22px}.bot>div+div{border-left:1px solid #DCD8CE}`,
 html:`${nav()}<main style="display:grid;grid-template-columns:1fr 1fr;gap:80px;padding:68px 72px 0;align-items:center"><div><h1>${H}</h1><p class="sub">${SUB}</p>${input}${trial}</div>
 <div class="stack"><div class="card top"><div style="display:flex;justify-content:space-between;margin-bottom:14px"><small class="k">Halden Freight · Austin TX · why now</small>${ex}</div><p class="q">${quote}</p><small class="src">Careers page, 18 hours ago ↗</small></div>
 <div class="card bot"><div><small class="k">Decision maker</small><p><strong>Dana Ruiz</strong></p><p class="mail">Head of Operations</p><p class="mail">d••••@halden••••.com <em class="ok">✓ Checked</em></p></div><div><small class="k">First email</small><p><em class="ok">✓</em> 10 of 10 checks passed</p><p class="mail">Nothing sends until you approve.</p><p style="margin-top:12px;display:flex;gap:8px"><a class="btn">Approve</a><a class="ghost">Not a fit</a></p></div></div></div></main>`},
'4-stark-cobalt':{v:{bg:'#FFFFFF',surf:'#F8FAFC',line:'#E2E8F0',ink:'#0F172A',muted:'#475569',acc:'#1D4ED8',accInk:'#fff',ok:'#15803D',mark:'#DBEAFE',r:'6px',head:'Inter, sans-serif',hw:'700',hs:'60px',ls:'-.04em',body:'Inter, sans-serif'},
 css:`.c4{padding:56px 72px 0;max-width:1000px}.c4 .ask .row{background:#fff}
 .strip{margin:40px 72px 0;display:grid;grid-template-columns:1fr 1.6fr 1.2fr;border:1px solid #E2E8F0;border-radius:10px}.strip>div{padding:20px 24px;border-right:1px solid #E2E8F0}.strip>div:last-child{border:0}
 .sh{display:flex;justify-content:space-between;align-items:center;margin:40px 72px -26px;font-size:13px;color:#475569}.fit{display:flex;flex-direction:column;gap:4px;font-size:14px;margin-top:6px}`,
 html:`${nav()}<main class="c4"><h1>${H}</h1><p class="sub">${SUB}</p>${input}</main>
 <div class="sh"><span>What one company looks like</span>${ex}</div>
 <div class="strip"><div><small class="k">Buyer fit</small><strong>Halden Freight</strong><div class="fit"><span><em class="ok">✓</em> US logistics</span><span><em class="ok">✓</em> 42 staff</span><span><em class="ok">✓</em> Hiring ops lead</span></div></div><div><small class="k">Why now, their words</small><p class="q">${quote}</p><small class="src">Careers page · 18 hours ago</small></div><div><small class="k">Contact and first email</small><p><strong>Dana Ruiz</strong>, Head of Ops</p><p class="mail">d••••@halden••••.com <em class="ok">✓</em></p><p style="margin-top:8px"><em class="ok">✓</em> 10 of 10 checks passed</p></div></div>`},
'5-graphite-sand':{v:{bg:'#F6F6F4',surf:'#FFFFFF',line:'#E4E4E0',ink:'#111827',muted:'#4B5563',acc:'#D97706',accInk:'#fff',ok:'#16A34A',mark:'#FDE9C8',r:'10px',head:'"Inter Display", Inter, sans-serif',hw:'600',hs:'64px',ls:'-.035em',body:'Inter, sans-serif',shadow:'0 24px 60px -30px rgba(17,24,39,.3)'},
 css:`.band{background:#121316;color:#F3F4F6;margin-top:56px;padding:44px 72px;display:grid;grid-template-columns:1fr 1fr;gap:60px;min-height:300px}.band h2{font:600 36px/1.1 "Inter Display",Inter;letter-spacing:-.03em}.band p{color:#9CA3AF;max-width:30em}`,
 html:`${nav()}<main style="display:grid;grid-template-columns:1fr 1fr;gap:72px;padding:60px 72px 0;align-items:center"><div><h1>${H}</h1><p class="sub">${SUB}</p>${input}${trial}</div>${card}</main>
 <section class="band"><h2>Proof you can read, not a score you have to trust.</h2><p>Every company comes with the exact line it published and where. If it isn’t a fit, skip it and a replacement arrives. Your skips teach the next batch.</p></section>`},
};
for(const [n,p] of Object.entries(pages)) fs.writeFileSync(n+'.html',`<!doctype html><html><head><meta charset="utf-8"><title>Frithly concept ${n}</title><style>${base(p.v)}${p.css||''}</style></head><body>${p.html}</body></html>`);
