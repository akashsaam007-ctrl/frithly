import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkAddresses, classifyRcpt, findMailbox, mailProvider } from './mailbox';

type Mode = { valid?: string[]; catchAll?: boolean; greylist?: boolean; ms365?: boolean; refuseSender?: boolean; dropAfter?: number };

/** Fake mail server that behaves like the real kinds we meet. Records every RCPT and session. */
function fake(mode: Mode) {
  const log = { rcpts: [] as string[], sessions: 0, data: false };
  const srv = net.createServer((s) => {
    log.sessions++;
    let n = 0;
    s.write('220 mx.test ESMTP\r\n');
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (/^EHLO/i.test(line)) s.write('250-mx.test\r\n250-SIZE 1000\r\n250 OK\r\n');
        else if (/^MAIL FROM/i.test(line)) s.write(mode.refuseSender ? '554 5.7.1 Service unavailable; client host blocked using Spamhaus\r\n' : '250 2.1.0 OK\r\n');
        else if (/^RCPT TO/i.test(line)) {
          const a = line.match(/<(.+)>/)?.[1] ?? '';
          log.rcpts.push(a); n++;
          if (mode.dropAfter && n > mode.dropAfter) { s.write('421 4.7.0 Too many recipients, closing\r\n'); s.end(); return; }
          if (mode.greylist) s.write('451 4.7.1 Greylisted, try again later\r\n');
          else if (mode.catchAll || mode.valid?.includes(a)) s.write('250 2.1.5 OK\r\n');
          else if (mode.ms365) s.write('550 5.4.1 Recipient address rejected: Access denied. AS(201806281)\r\n');
          else s.write('550 5.1.1 The email account that you tried to reach does not exist\r\n');
        } else if (/^DATA/i.test(line)) { log.data = true; s.write('354 go\r\n'); }
        else if (/^QUIT/i.test(line)) { s.write('221 bye\r\n'); s.end(); }
      }
    });
    s.on('error', () => {});
  });
  return { srv, log };
}

const servers: Record<string, ReturnType<typeof fake> & { port: number }> = {};
const modes: Record<string, Mode> = {
  normal: { valid: ['dana.ruiz@halden.com'] },
  all: { catchAll: true },
  grey: { greylist: true },
  ms: { ms365: true, valid: ['druiz@halden.com'] },
  blocked: { refuseSender: true },
  drop: { dropAfter: 4 },
};
beforeAll(async () => {
  for (const [k, m] of Object.entries(modes)) {
    const f = fake(m);
    await new Promise<void>((r) => f.srv.listen(0, '127.0.0.1', r));
    servers[k] = { ...f, port: (f.srv.address() as net.AddressInfo).port };
  }
});
afterAll(() => Object.values(servers).forEach((s) => s.srv.close()));
const at = (k: string) => ({ host: '127.0.0.1', port: servers[k].port, delayMs: 0 });

describe('findMailbox', () => {
  it('finds the real mailbox and stops there', async () => {
    const r = await findMailbox('Dana Ruiz', 'halden.com', at('normal'));
    expect(r.catchAll).toBe(false);
    expect(r.best?.email).toBe('dana.ruiz@halden.com');
    expect(r.results.map((x) => x.status)).toEqual(['invalid', 'valid']);
    expect(servers.normal.log.data).toBe(false); // never sends mail
  });

  it('checks every combination with stopAtFirstValid off', async () => {
    const r = await findMailbox('Dana Ruiz', 'halden.com', { ...at('normal'), stopAtFirstValid: false, max: 12 });
    expect(r.results).toHaveLength(12);
    expect(r.results.filter((x) => x.status === 'valid').map((x) => x.email)).toEqual(['dana.ruiz@halden.com']);
  });

  it('reconnects instead of asking too much in one session', async () => {
    const before = servers.normal.log.sessions;
    await findMailbox('Sam Tran', 'halden.com', { ...at('normal'), stopAtFirstValid: false, max: 20, perSession: 8 });
    expect(servers.normal.log.sessions - before).toBe(3); // 22 questions incl. 2 catch-all probes, 8 per session
  });

  it('spots a server that accepts everything', async () => {
    const r = await findMailbox('Dana Ruiz', 'halden.com', at('all'));
    expect(r.catchAll).toBe(true);
    expect(r.best).toBeNull();
    expect(r.results.every((x) => x.status === 'accept_all')).toBe(true);
    expect(servers.all.log.rcpts).toHaveLength(2); // only the two made-up probes
  });

  it('reads Microsoft 365 "access denied" as no such user', async () => {
    const r = await findMailbox('Dana Ruiz', 'halden.com', at('ms'));
    expect(r.best?.email).toBe('druiz@halden.com');
    expect(r.results[0].status).toBe('invalid');
  });

  it('reports greylisting as try later', async () => {
    const r = await findMailbox('Dana Ruiz', 'halden.com', { ...at('grey'), max: 3 });
    expect(r.catchAll).toBeNull();
    expect(r.results.every((x) => x.status === 'retry')).toBe(true);
    expect(r.note).toMatch(/try again later/);
  });

  it('says when the server refuses to talk to the checker', async () => {
    const r = await findMailbox('Dana Ruiz', 'halden.com', at('blocked'));
    expect(r.best).toBeNull();
    expect(r.results.every((x) => x.status === 'unknown')).toBe(true);
    expect(r.note).toMatch(/refused to talk/);
  });

  it('stops when the server closes the session', async () => {
    const r = await findMailbox('Dana Ruiz', 'halden.com', { ...at('drop'), max: 10, perSession: 50 });
    expect(r.error).toMatch(/ended the session/);
    expect(r.results.filter((x) => x.code).length).toBe(3);
    expect(r.results.slice(3).every((x) => x.status === 'unknown')).toBe(true);
  });

  it('skips personal email domains', async () => {
    const r = await findMailbox('Dana Ruiz', 'gmail.com');
    expect(r.results).toHaveLength(0);
    expect(r.note).toMatch(/personal/);
  });
});

describe('helpers', () => {
  it('classifies replies', () => {
    expect(classifyRcpt(250, 'OK')).toBe('valid');
    expect(classifyRcpt(550, '5.1.1 user unknown')).toBe('invalid');
    expect(classifyRcpt(450, 'mailbox busy')).toBe('retry');
    expect(classifyRcpt(554, 'blocked')).toBe('unknown');
    expect(classifyRcpt(550, '5.7.1 client host blocked using Spamhaus')).toBe('unknown');
  });
  it('names the provider from the MX host', () => {
    expect(mailProvider('aspmx.l.google.com')).toBe('Google Workspace');
    expect(mailProvider('acme-io.mail.protection.outlook.com')).toBe('Microsoft 365');
    expect(mailProvider('mx0a-001.pphosted.com')).toBe('Proofpoint');
  });
  it('checks a plain list of addresses too', async () => {
    const r = await checkAddresses('halden.com', [{ email: 'nobody@halden.com' }, { email: 'dana.ruiz@halden.com' }], at('normal'));
    expect(r.best?.email).toBe('dana.ruiz@halden.com');
  });
});
