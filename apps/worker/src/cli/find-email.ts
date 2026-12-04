/**
 * Email finder: every likely address for a person at a company, checked against the company's
 * own mail server. Run it on the VPS (needs outbound port 25).
 *
 *   pnpm --filter @frithly/worker find-email "Dana Ruiz" halden.com
 *   pnpm --filter @frithly/worker find-email "Dana Ruiz" halden.com --all        check every combination
 *   pnpm --filter @frithly/worker find-email "Dana Ruiz" halden.com --list       only list the combinations
 *   pnpm --filter @frithly/worker find-email --csv people.csv --out found.csv    many people (columns: name,domain)
 *
 * Options: --json, --max N (default 30), --retry (wait 90s and ask again on "try later"),
 *          --host H --port P (test server instead of the real MX).
 *
 * Politeness: one domain at a time, a pause between questions, one run per domain per 30 minutes
 * (results are cached in .find-email-cache.json next to where you run it). Never sends mail.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { allEmailCandidates } from '@frithly/core';
import { findMailbox, type MailboxReport } from '@frithly/engine';

const args = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const val = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const positional = args.filter((a, i) => !a.startsWith('--') && !['--max', '--host', '--port', '--csv', '--out'].includes(args[i - 1] ?? ''));

const CACHE = '.find-email-cache.json';
const COOLDOWN_MS = 30 * 60_000;
type Cache = Record<string, { at: number; report: MailboxReport }>;
const cache: Cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
const saveCache = () => writeFileSync(CACHE, JSON.stringify(cache, null, 1));

const LABEL: Record<string, string> = { valid: 'REAL MAILBOX', invalid: 'does not exist', accept_all: 'accepts all', retry: 'try later', unknown: 'unknown' };

async function one(name: string, domain: string): Promise<MailboxReport> {
  const key = `${name.toLowerCase()}|${domain.toLowerCase()}`;
  const hit = cache[key];
  if (hit && Date.now() - hit.at < COOLDOWN_MS && !val('--host')) return hit.report;
  const report = await findMailbox(name, domain, {
    max: Number(val('--max') ?? 30),
    stopAtFirstValid: !flag('--all'),
    retryAfterMs: flag('--retry') ? 90_000 : 0,
    host: val('--host'),
    port: val('--port') ? Number(val('--port')) : undefined,
  });
  if (!val('--host')) { cache[key] = { at: Date.now(), report }; saveCache(); }
  return report;
}

function print(name: string, r: MailboxReport) {
  console.log(`\n${name} at ${r.domain}`);
  console.log(`Mail server: ${r.mx ?? 'none'} (${r.provider})${r.catchAll === true ? ' · accepts every address' : r.catchAll === false ? ' · rejects unknown addresses' : ''}`);
  for (const x of r.results) {
    const code = x.code ? `  ${x.code}` : '';
    console.log(`  ${x.status === 'valid' ? '✓' : x.status === 'invalid' ? '✗' : '?'} ${x.email.padEnd(40)} ${LABEL[x.status]}${code}`);
  }
  if (r.best) console.log(`\nFound: ${r.best.email}`);
  else console.log('\nNo confirmed mailbox.');
  if (r.note) console.log(r.note);
  if (r.error) console.log(`(${r.error})`);
}

function parseCsv(text: string) {
  const rows = text.split(/\r?\n/).filter((l) => l.trim());
  const split = (l: string) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"').trim());
  const head = split(rows[0]).map((h) => h.toLowerCase());
  const ni = head.findIndex((h) => /name/.test(h));
  const di = head.findIndex((h) => /domain|website|company_domain/.test(h));
  if (ni < 0 || di < 0) throw new Error('CSV needs a "name" column and a "domain" column');
  return rows.slice(1).map(split).map((c) => ({ name: c[ni], domain: c[di] })).filter((r) => r.name && r.domain);
}

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

async function main() {
  const csv = val('--csv');
  if (csv) {
    const people = parseCsv(readFileSync(csv, 'utf8'));
    const out = ['name,domain,email,status,mail_server,provider,note'];
    for (const [i, p] of people.entries()) {
      process.stdout.write(`[${i + 1}/${people.length}] ${p.name} @ ${p.domain} ... `);
      const r = await one(p.name, p.domain);
      const status = r.best ? 'valid' : r.catchAll ? 'accept_all' : r.results.some((x) => x.status === 'retry') ? 'retry' : r.results.length && r.results.every((x) => x.status === 'invalid') ? 'not_found' : 'unknown';
      const email = r.best?.email ?? (r.catchAll ? r.results[0]?.email ?? '' : '');
      console.log(status === 'valid' ? email : status);
      out.push([p.name, r.domain, email, status, r.mx ?? '', r.provider, r.note ?? ''].map(csvCell).join(','));
      // A pause between companies too.
      if (i < people.length - 1) await new Promise((res) => setTimeout(res, 1500));
    }
    const dest = val('--out') ?? csv.replace(/\.csv$/i, '') + '-found.csv';
    writeFileSync(dest, out.join('\n') + '\n');
    console.log(`\nSaved ${dest}`);
    return;
  }

  const [name, domain] = positional;
  if (!name || !domain) {
    console.log('Usage: find-email "Full Name" company.com [--all] [--list] [--json]\n       find-email --csv people.csv [--out found.csv]');
    process.exit(1);
  }
  if (flag('--list')) {
    const c = allEmailCandidates(name, domain);
    if (flag('--json')) console.log(JSON.stringify(c, null, 2));
    else c.forEach((x, i) => console.log(`${String(i + 1).padStart(2)}. ${x.email.padEnd(40)} ${x.pattern}${x.variant !== 'as written' ? `  (${x.variant})` : ''}`));
    return;
  }
  const r = await one(name, domain);
  if (flag('--json')) console.log(JSON.stringify(r, null, 2));
  else print(name, r);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
