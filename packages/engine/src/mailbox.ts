import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { allEmailCandidates, PERSONAL_DOMAINS } from '@frithly/core';
import { resolveMx } from './dns';

/**
 * Mailbox checker: builds every likely address for a person at a domain and asks the domain's
 * own mail server, one polite session at a time, which of them it would accept.
 *
 * It never sends mail: the session stops at RCPT TO and quits before DATA.
 * Needs outbound port 25 (a VPS with it unblocked); most clouds block it. Set VERIFY_HELO to a
 * hostname whose forward and reverse DNS match, and VERIFY_FROM to an address on a domain you own,
 * or many servers will refuse to answer honestly.
 */

export type MailboxStatus =
  | 'valid'      // the server accepted this address and rejects made-up ones
  | 'invalid'    // the server said this mailbox does not exist
  | 'accept_all' // the server accepts every address, so this one can't be confirmed
  | 'retry'      // temporary refusal (greylisting or rate limit); try again later
  | 'unknown';   // no clear answer (timeouts, policy refusals, connection dropped)

export interface MailboxResult { email: string; pattern?: string; variant?: string; status: MailboxStatus; code?: number; reply?: string }

export interface MailboxReport {
  domain: string;
  mx: string | null;
  provider: string;
  catchAll: boolean | null;
  results: MailboxResult[];
  best: MailboxResult | null;
  checked: number;
  note?: string;
  error?: string;
}

export interface CheckOptions {
  /** Most addresses to ask about in one run. Keeps each check small and polite. Default 30. */
  max?: number;
  /** Stop at the first confirmed mailbox. Default true: fewer questions, less chance of being throttled. */
  stopAtFirstValid?: boolean;
  /** Pause between questions in a session, ms. Default 300. */
  delayMs?: number;
  /** Questions per connection before reconnecting. Default 15. */
  perSession?: number;
  /** On a temporary refusal, wait this long and ask once more. 0 = don't. Default 0. */
  retryAfterMs?: number;
  /** For tests: talk to this host and port instead of the domain's MX. */
  host?: string;
  port?: number;
  timeoutMs?: number;
}

const PROVIDERS: [string, RegExp][] = [
  ['Google Workspace', /google\.com$|googlemail\.com$/i],
  ['Microsoft 365', /protection\.outlook\.com$|outlook\.com$/i],
  ['Proofpoint', /pphosted\.com$|ppe-hosted\.com$/i],
  ['Mimecast', /mimecast\.com$/i],
  ['Barracuda', /barracudanetworks\.com$/i],
  ['Cisco IronPort', /iphmx\.com$/i],
  ['Zoho Mail', /zoho\.(com|in|eu)$/i],
  ['Amazon WorkMail', /awsapps\.com$|amazonaws\.com$/i],
];
/** Security gateways usually accept everything at this stage and sort it out later. */
const GATEWAYS = new Set(['Proofpoint', 'Mimecast', 'Barracuda', 'Cisco IronPort']);

export const mailProvider = (mx: string | null) => (mx ? PROVIDERS.find(([, re]) => re.test(mx.replace(/\.$/, '')))?.[0] ?? 'Other' : 'None');

/** The server refusing to talk to us (blocklists, reputation, policy), as opposed to "no such user". */
const REFUSAL = /spamhaus|block ?list|black ?list|blocked|reputation|not authori[sz]ed|relay|policy|rbl|dnsbl|client host|helo/i;

export function classifyRcpt(code: number, text: string): MailboxStatus {
  if (code === 250 || code === 251) return 'valid';
  if (code >= 400 && code < 500) return 'retry';
  if (code >= 550 && code <= 553) {
    // Microsoft 365 answers "550 5.4.1 ... Access denied" for unknown users: that is a real "no".
    if (/5\.4\.1/.test(text) && /access denied/i.test(text)) return 'invalid';
    if (/5\.1\.[01-6]|no such|unknown|not exist|does not exist|user ?unknown|invalid (recipient|mailbox|address)|mailbox (unavailable|not found)|undeliverable|recipient (rejected|not found)/i.test(text)) return 'invalid';
    if (REFUSAL.test(text)) return 'unknown';
    return 'invalid';
  }
  return 'unknown';
}

class Session {
  private buf = '';
  private waiter: ((r: { code: number; text: string }) => void) | null = null;
  private closed = false;
  private constructor(private sock: net.Socket, private timeoutMs: number) {
    sock.on('data', (d) => {
      this.buf += d.toString('latin1');
      if (/(?:^|\r\n)\d{3} [^\r\n]*\r\n$/.test(this.buf) && this.waiter) {
        const lines = this.buf.trim().split('\r\n');
        this.buf = '';
        const w = this.waiter; this.waiter = null;
        w({ code: Number(lines[lines.length - 1].slice(0, 3)), text: lines.map((l) => l.slice(4)).join(' ').trim() });
      }
    });
    sock.on('close', () => { this.closed = true; });
  }
  static open(host: string, port: number, timeoutMs: number): Promise<Session> {
    return new Promise((res, rej) => {
      const sock = net.connect({ host, port });
      sock.setTimeout(timeoutMs, () => sock.destroy(new Error('connection timed out')));
      sock.once('connect', () => res(new Session(sock, timeoutMs)));
      sock.once('error', rej);
    });
  }
  read(): Promise<{ code: number; text: string }> {
    if (this.closed) return Promise.reject(new Error('server closed the connection'));
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.waiter = null; rej(new Error('no reply in time')); }, this.timeoutMs);
      this.waiter = (r) => { clearTimeout(t); res(r); };
    });
  }
  cmd(c: string) { this.sock.write(c + '\r\n'); return this.read(); }
  async close() { try { this.sock.write('QUIT\r\n'); } catch { /* already gone */ } this.sock.destroy(); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Open a session and get as far as MAIL FROM. Tries each MX host in priority order. */
async function start(hosts: string[], port: number, timeoutMs: number): Promise<{ s: Session; host: string }> {
  const helo = process.env.VERIFY_HELO ?? 'verify.frithly.com';
  const from = process.env.VERIFY_FROM ?? 'verify@frithly.com';
  let last: Error = new Error('no mail server to try');
  for (const host of hosts) {
    let s: Session | null = null;
    try {
      s = await Session.open(host, port, timeoutMs);
      const hi = await s.read();
      if (hi.code !== 220) throw new Error(`refused at greeting: ${hi.code} ${hi.text}`);
      let e = await s.cmd(`EHLO ${helo}`);
      if (e.code !== 250) e = await s.cmd(`HELO ${helo}`);
      if (e.code !== 250) throw new Error(`refused our hello: ${e.code} ${e.text}`);
      const m = await s.cmd(`MAIL FROM:<${from}>`);
      if (m.code !== 250) throw new Error(`refused our sender: ${m.code} ${m.text}`);
      return { s, host };
    } catch (err) {
      last = err as Error;
      await s?.close();
    }
  }
  throw last;
}

/** Ask the server about specific addresses. Lower level than findMailbox; no name needed. */
export async function checkAddresses(domain: string, emails: { email: string; pattern?: string; variant?: string }[], opts: CheckOptions = {}): Promise<MailboxReport> {
  const d = domain.toLowerCase().replace(/^www\./, '');
  const o = { max: 30, stopAtFirstValid: true, delayMs: 300, perSession: 15, retryAfterMs: 0, timeoutMs: 20000, ...opts };
  const list = emails.slice(0, o.max);
  const report: MailboxReport = { domain: d, mx: null, provider: 'None', catchAll: null, results: [], best: null, checked: 0 };

  let hosts: string[];
  if (o.host) hosts = [o.host];
  else {
    const mx = await resolveMx(d).catch(() => []);
    hosts = mx.sort((a, b) => a.priority - b.priority).map((x) => x.exchange).filter(Boolean);
  }
  if (!hosts.length) {
    report.note = 'This domain has no mail server, so none of these addresses can receive mail.';
    report.results = list.map((e) => ({ ...e, status: 'invalid' }));
    return report;
  }
  report.mx = hosts[0];
  report.provider = o.host ? 'Test server' : mailProvider(hosts[0]);
  const port = o.port ?? 25;

  // Two made-up addresses first: if the server accepts those, it accepts everything.
  let sess: { s: Session; host: string };
  try {
    sess = await start(hosts, port, o.timeoutMs);
  } catch (e) {
    report.error = (e as Error).message;
    report.note = REFUSAL.test(report.error)
      ? 'The mail server refused to talk to this checker (often a blocklist or a missing reverse DNS on the checking server). Nothing about these addresses is known.'
      : 'Could not reach the mail server. Nothing about these addresses is known.';
    report.results = list.map((e) => ({ ...e, status: 'unknown' }));
    return report;
  }
  report.mx = sess.host;
  if (!o.host) report.provider = mailProvider(sess.host);

  const pending = [...list];
  let asked = 0;
  try {
    const probes = [`zq${randomBytes(5).toString('hex')}@${d}`, `no-reply-${randomBytes(4).toString('hex')}x@${d}`];
    const fake = [];
    for (const p of probes) { fake.push(await sess.s.cmd(`RCPT TO:<${p}>`)); asked++; await sleep(o.delayMs); }
    const accepted = fake.filter((f) => f.code === 250 || f.code === 251).length;
    report.catchAll = accepted > 0 ? true : fake.every((f) => classifyRcpt(f.code, f.text) === 'invalid') ? false : null;

    if (report.catchAll) {
      report.results = list.map((e) => ({ ...e, status: 'accept_all' }));
      report.note = 'This server accepts every address, including made-up ones, so no single address can be confirmed. The first one listed follows the most common pattern.';
      return report;
    }

    while (pending.length) {
      if (asked >= o.perSession) {
        await sess.s.close();
        await sleep(o.delayMs * 3);
        sess = await start(hosts, port, o.timeoutMs);
        asked = 0;
      }
      const e = pending.shift()!;
      const r = await sess.s.cmd(`RCPT TO:<${e.email}>`);
      asked++;
      // Unknown catch-all answer and a 250 here: the server may accept anything it can't route.
      const status = classifyRcpt(r.code, r.text);
      report.results.push({ ...e, status, code: r.code, reply: r.text.slice(0, 200) });
      if (r.code === 421) throw new Error(`server ended the session: ${r.text}`);
      if (status === 'valid' && o.stopAtFirstValid) break;
      if (pending.length) await sleep(o.delayMs);
    }
  } catch (e) {
    report.error = (e as Error).message;
    for (const rest of pending) if (!report.results.some((r) => r.email === rest.email)) report.results.push({ ...rest, status: 'unknown' });
  } finally {
    await sess.s.close();
  }

  // Greylisting: a temporary "try later". Ask once more after a wait, if allowed.
  const later = report.results.filter((r) => r.status === 'retry');
  if (later.length && o.retryAfterMs > 0 && !report.results.some((r) => r.status === 'valid')) {
    await sleep(o.retryAfterMs);
    const again = await checkAddresses(d, later, { ...opts, retryAfterMs: 0, max: later.length });
    for (const a of again.results) {
      const i = report.results.findIndex((r) => r.email === a.email);
      if (i >= 0) report.results[i] = a;
    }
  }

  report.checked = report.results.filter((r) => r.code !== undefined).length;
  report.best = report.results.find((r) => r.status === 'valid') ?? null;
  if (!report.best) {
    const p = report.provider;
    if (report.results.some((r) => r.status === 'retry')) report.note = 'The server asked us to try again later (greylisting). Run the check again in a few minutes.';
    else if (report.catchAll === null && GATEWAYS.has(p)) report.note = `${p} filters mail before it reaches the mailbox and rarely says which addresses exist.`;
    else if (report.results.length && report.results.every((r) => r.status === 'invalid')) report.note = 'The server rejected every combination. This person may use a different name at work, or may have left.';
  }
  return report;
}

/** Build every likely address for a person and find which one the company's mail server accepts. */
export async function findMailbox(fullName: string, domain: string, opts: CheckOptions & { knownPattern?: string } = {}): Promise<MailboxReport> {
  const d = domain.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').split('/')[0];
  const cands = allEmailCandidates(fullName, d, opts.knownPattern);
  if (PERSONAL_DOMAINS.has(d)) return { domain: d, mx: null, provider: 'Personal email', catchAll: null, results: [], best: null, checked: 0, note: 'This is a personal email provider, not a company domain. Their servers do not answer these checks.' };
  if (!cands.length) return { domain: d, mx: null, provider: 'None', catchAll: null, results: [], best: null, checked: 0, note: 'Need at least a first name.' };
  return checkAddresses(d, cands, opts);
}
