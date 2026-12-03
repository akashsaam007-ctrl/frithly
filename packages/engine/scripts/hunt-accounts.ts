/** For each candidate: ATS jobs → Tier 2 hiring signals + system evidence; company news → layoffs and extra events. */
import { readFileSync, writeFileSync } from 'node:fs';
import { detectAts, fetchJobs, plain } from '../src/scanners/ats';
import { newsByQuery } from '../src/scanners/news';

const ROLES: Record<string, { signal: string; re: RegExp }[]> = {
  mfg: [
    { signal: 'FP&A or Controller opening', re: /\b(fp&a|financial (planning|analyst)|controller|accounting manager|senior accountant)\b/i },
    { signal: 'AP backlog', re: /accounts payable|\bAP (specialist|clerk|coordinator)\b/i },
    { signal: 'Order-desk hiring', re: /order entry|inside sales|customer service rep/i },
    { signal: 'Demand or supply planner hire', re: /demand planner|supply planner|inventory (analyst|control)|planner\/buyer|materials planner/i },
  ],
  ecom: [
    { signal: 'First analyst or finance hire', re: /data analyst|ecommerce analyst|accountant|fp&a/i },
    { signal: 'Support hiring for order enquiries', re: /customer (experience|service|care)/i },
  ],
  saas: [
    { signal: 'RevOps or CS leader hire', re: /rev(enue)? ?ops|revenue operations|(vp|head|director).{0,20}customer success/i },
    { signal: 'Finance or data hire', re: /revenue accountant|fp&a|analytics engineer|(senior |staff )?accountant|controller|billing/i },
  ],
  ai: [
    { signal: 'Hiring to fix AI quality', re: /(ai|ml|llm|machine learning).{0,30}(engineer|scientist)|evaluation|reliability/i },
    { signal: 'Finance or data hire', re: /revenue accountant|fp&a|controller|accountant/i },
  ],
};
const SYSTEMS = /\b(NetSuite|Epicor|Infor|SAP|Oracle|Dynamics 365|Acumatica|QuickBooks|Sage Intacct|Fishbowl|Salesforce|HubSpot|Excel|Stripe|Chargebee|Zuora|Maxio|Snowflake|BigQuery|Coupa|bill\.com|Shopify|Workday|Power BI|Tableau)\b/g;
const MANUAL = /reconcil|spreadsheet|excel|month-end close|manual/i;

const cands = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const out = [];
for (const c of cands) {
  const r: Record<string, unknown> = { ...c, ats: null, jobs: 0, hiring: [], systems: [], manual: false, layoffs: [], extra: [] };
  try {
    const ats = await detectAts(c.domain);
    if (ats) {
      r.ats = `${ats.provider}:${ats.slug}`;
      const jobs = await fetchJobs(ats);
      r.jobs = jobs.length;
      const since = Date.now() - 90 * 86_400_000;
      const sys = new Set<string>();
      for (const rule of ROLES[c.icp]) {
        const hits = jobs.filter((j) => j.postedAt.getTime() >= since && rule.re.test(j.title));
        if (hits.length) (r.hiring as unknown[]).push({ signal: rule.signal, n: hits.length, titles: hits.slice(0, 3).map((h) => h.title), url: hits[0].url, at: hits[0].postedAt.toISOString().slice(0, 10) });
      }
      for (const j of jobs) {
        const t = plain(j.text ?? '');
        for (const m of t.matchAll(SYSTEMS)) sys.add(m[1]);
        if (/financ|account|controller|fp&a|ops|operations|revenue|billing/i.test(j.title) && MANUAL.test(t)) r.manual = true;
      }
      r.systems = [...sys];
    }
    r.layoffs = (await newsByQuery(c.name, c.domain, 'layoff', 90)).map((n) => ({ title: n.title, at: n.at.toISOString().slice(0, 10), url: n.url }));
    r.extra = [...(await newsByQuery(c.name, c.domain, 'expansion', 120)), ...(await newsByQuery(c.name, c.domain, 'leadership', 120))]
      .map((n) => ({ title: n.title, at: n.at.toISOString().slice(0, 10), url: n.url, subtype: n.subtype }));
  } catch (e) { r.error = String(e).slice(0, 120); }
  console.log(`${c.name.padEnd(26)} ats=${r.ats ?? '-'} jobs=${r.jobs} hiring=${(r.hiring as unknown[]).length} sys=${(r.systems as string[]).length} layoffs=${(r.layoffs as unknown[]).length} extra=${(r.extra as unknown[]).length}`);
  out.push(r);
}
writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
