import { describe, expect, it } from 'vitest';
import { allPass, checkEmail, dailyCap, decrypt, emailCandidates, detectPattern, encrypt, inWindow, quickClassify, startsPerDay } from './index';

describe('emailCandidates', () => {
  it('builds common patterns in order', () => {
    const c = emailCandidates('Priya Raman', 'Acme.io').map((x) => x.email);
    expect(c.slice(0, 4)).toEqual(['priya@acme.io', 'priya.raman@acme.io', 'priyaraman@acme.io', 'praman@acme.io']);
  });
  it('puts a known pattern first and strips accents', () => {
    const c = emailCandidates('José Núñez', 'x.com', '{fi}{l}');
    expect(c[0].email).toBe('jnunez@x.com');
  });
  it('skips last-name patterns for single names', () => {
    expect(emailCandidates('Madonna', 'x.com').map((x) => x.email)).toEqual(['madonna@x.com']);
  });
  it('detects pattern', () => {
    expect(detectPattern('p.raman@acme.io', 'Priya Raman')).toBe('{fi}.{l}');
  });
});

describe('checkEmail', () => {
  const good = {
    subject: 'your three sdr roles',
    body: 'Hi Priya,\nSaw Acme is hiring three SDRs this month.\nTeams that hire SDRs before the list is ready usually burn the first quarter on research.\nWe gave Northwind 40 qualified accounts a week.\nWorth a quick look?',
    companyName: 'Acme Inc',
    domain: 'acme.io',
    contactRole: 'VP Sales',
    signalLabel: 'Hiring 3 SDRs',
    emailStatus: 'valid' as const,
    postalAddress: '14 MG Road, Bengaluru',
    optOutLine: 'Reply "no" and I will not email again.',
  };
  it('passes all 11 for a good email', () => {
    const r = checkEmail(good);
    expect(r).toHaveLength(11);
    expect(r.filter((x) => !x.pass).map((x) => x.id)).toEqual([]);
    expect(allPass(r)).toBe(true);
  });
  it('fails compliance without address', () => {
    const r = checkEmail({ ...good, postalAddress: '' });
    expect(r.find((x) => x.id === 'compliance')!.pass).toBe(false);
  });
  it('fails on pitch words, links, placeholders, uppercase subject', () => {
    const r = checkEmail({ ...good, subject: 'Quick Question', body: good.body + '\nOur AI platform at https://x.com [link]' });
    const failed = r.filter((x) => !x.pass).map((x) => x.id);
    expect(failed).toEqual(expect.arrayContaining(['pitch', 'placeholders', 'subject', 'buzz']));
  });
});

describe('schedule', () => {
  it('ramps warm-up from 10 to cap', () => {
    expect(dailyCap(1)).toBe(10);
    expect(dailyCap(21)).toBe(40);
    expect(dailyCap(60)).toBe(40);
    expect(startsPerDay(80)).toBe(16);
  });
  it('respects window', () => {
    const w = { tz: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 };
    expect(inWindow(new Date('2026-12-01T05:00:00Z'), w)).toBe(true); // Tue 10:30 IST
    expect(inWindow(new Date('2026-12-05T05:00:00Z'), w)).toBe(false); // Sat
  });
});

describe('crypto and replies', () => {
  it('round-trips', () => {
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    expect(decrypt(encrypt('secret'))).toBe('secret');
  });
  it('classifies quick replies', () => {
    expect(quickClassify('Re: x', 'No\n\nOn Tue...')).toBe('not_interested');
    expect(quickClassify('Automatic reply', 'I am out of office')).toBe('out_of_office');
    expect(quickClassify('Re: x', 'please remove me from your list')).toBe('optout');
    expect(quickClassify('Re: x', 'Sounds interesting, tell me more')).toBe('other');
    expect(quickClassify('Re: x', 'Thanks, not right now. Check back in February.')).toBe('later');
  });
});

import { allEmailCandidates } from './permutations';
describe('allEmailCandidates', () => {
  it('lists common patterns first and covers the rest', () => {
    const c = allEmailCandidates('Dana Ruiz', 'Halden.com').map((x) => x.email);
    expect(c.slice(0, 4)).toEqual(['dana@halden.com', 'dana.ruiz@halden.com', 'danaruiz@halden.com', 'druiz@halden.com']);
    expect(c).toContain('ruiz.dana@halden.com');
    expect(c).toContain('dana.r@halden.com');
    expect(new Set(c).size).toBe(c.length);
  });
  it('handles middle names, compound and hyphenated names', () => {
    const c = allEmailCandidates('Gabriel José García Márquez', 'acme.io').map((x) => x.email);
    expect(c).toContain('gabriel.marquez@acme.io');
    expect(c).toContain('gabriel.j.marquez@acme.io');
    expect(c).toContain('gabriel.josegarciamarquez@acme.io');
    const h = allEmailCandidates('Anne-Marie Smith-Jones', 'acme.io').map((x) => x.email);
    expect(h).toContain('annemarie.smithjones@acme.io');
    expect(h).toContain('anne.jones@acme.io');
  });
  it('skips last-name patterns when there is only a first name', () => {
    const c = allEmailCandidates('Priya', 'acme.io');
    expect(c.map((x) => x.email)).toEqual(['priya@acme.io']);
  });
});

import { footer as foot2, inEuUk } from './compliance';
describe('EU and UK footer', () => {
  it('spots EU and UK companies by country or domain', () => {
    expect(inEuUk('Germany')).toBe(true);
    expect(inEuUk('United Kingdom')).toBe(true);
    expect(inEuUk('UK')).toBe(true);
    expect(inEuUk('United States', 'acme.de')).toBe(false); // recorded country wins
    expect(inEuUk(null, 'acme.co.uk')).toBe(true);
    expect(inEuUk(null, 'acme.fr')).toBe(true);
    expect(inEuUk(null, 'acme.com')).toBe(false);
    expect(inEuUk('India', 'acme.in')).toBe(false);
  });
  it('adds the details sentence only when asked, once', () => {
    const plain = foot2('Akash\nFrithly', '12 MG Road, Bengaluru 560001', 'Not relevant? Just reply "no" and I won\'t email again.');
    expect(plain).not.toMatch(/where I found/);
    const eu = foot2('Akash\nFrithly', '12 MG Road, Bengaluru 560001', 'Not relevant? Just reply "no" and I won\'t email again.', { detailsLine: true });
    expect(eu).toBe('Akash\nFrithly\n\nNot relevant? Just reply "no" and I won\'t email again. Happy to say where I found your details if you ask.\n12 MG Road, Bengaluru 560001');
    const already = foot2('A', 'B', 'Reply "no" to stop. Happy to say where I got your details.', { detailsLine: true });
    expect(already.match(/where I/g)).toHaveLength(1);
  });
});

import { emailConfidence, isSmallCompany, patternOf, patternStrength } from './permutations';
describe('email confidence', () => {
  it('grades patterns', () => {
    expect(patternStrength('{f}.{l}')).toBe('strong');
    expect(patternStrength('{fi}{l}')).toBe('medium');
    expect(patternStrength('{f}')).toBe('weak');
    expect(patternStrength('{fi}{li}')).toBe('weak');
  });
  it('reads company size', () => {
    expect(isSmallCompany('1-10')).toBe(true);
    expect(isSmallCompany('11-50')).toBe(false);
    expect(isSmallCompany('18')).toBe(true);
    expect(isSmallCompany(null)).toBe(false);
  });
  it('trusts full names, doubts first-name addresses at bigger companies', () => {
    expect(emailConfidence({ via: 'checker', pattern: '{f}.{l}' })).toBe('high');
    expect(emailConfidence({ via: 'checker', pattern: '{f}', companySize: '201-1000' })).toBe('low');
    expect(emailConfidence({ via: 'checker', pattern: '{f}', companySize: '1-10' })).toBe('medium');
    expect(emailConfidence({ via: 'checker', pattern: '{f}', knownPattern: '{f}' })).toBe('high');
    expect(emailConfidence({ via: 'checker', pattern: '{fi}{l}', companySize: '51-200' })).toBe('medium');
  });
  it('grades provider results', () => {
    expect(emailConfidence({ via: 'provider', providerStatus: 'valid', pattern: '{f}.{l}' })).toBe('high');
    expect(emailConfidence({ via: 'provider', providerStatus: 'valid', pattern: '{f}', agreed: true })).toBe('high');
    expect(emailConfidence({ via: 'provider', providerStatus: 'valid', pattern: '{f}', companySize: '51-200' })).toBe('low');
    expect(emailConfidence({ via: 'provider', providerStatus: 'valid', pattern: null })).toBe('medium');
    expect(emailConfidence({ via: 'provider', providerStatus: 'risky', pattern: '{fi}{l}' })).toBe('low');
    expect(emailConfidence({ via: 'provider', providerStatus: 'risky', pattern: '{f}.{l}' })).toBe('medium');
  });
  it('a guess on a catch-all domain is only medium when colleagues confirm the format', () => {
    expect(emailConfidence({ via: 'guess', pattern: '{f}.{l}' })).toBe('low');
    expect(emailConfidence({ via: 'guess', pattern: '{f}.{l}', knownPattern: '{f}.{l}' })).toBe('medium');
  });
  it('finds the pattern of an address', () => {
    expect(patternOf('dana.ruiz@halden.com', 'Dana Ruiz')).toBe('{f}.{l}');
    expect(patternOf('dr0@halden.com', 'Dana Ruiz')).toBeNull();
  });
});

import { coldEmailBlocked } from './compliance';
describe('Germany and Austria', () => {
  it('blocks cold email by country, else by domain ending', () => {
    expect(coldEmailBlocked('Germany')).toBe(true);
    expect(coldEmailBlocked('Österreich')).toBe(true);
    expect(coldEmailBlocked(null, 'acme.de')).toBe(true);
    expect(coldEmailBlocked(null, 'acme.at')).toBe(true);
    expect(coldEmailBlocked('United States', 'acme.de')).toBe(false); // recorded country wins
    expect(coldEmailBlocked('France', 'acme.fr')).toBe(false);
    expect(coldEmailBlocked(null, 'acme.com')).toBe(false);
  });
});

import { ERASE_REQUEST, SOURCE_REQUEST } from './compliance';
describe('privacy requests in replies', () => {
  it('spots deletion requests, not plain opt-outs', () => {
    for (const t of ['Please delete my data.', 'Under GDPR I request you erase my personal data', 'Remove all of my details from your system', 'I invoke my right to be forgotten']) expect(ERASE_REQUEST.test(t)).toBe(true);
    for (const t of ['Remove me from your list', 'Unsubscribe', 'Please delete this thread, wrong person']) expect(ERASE_REQUEST.test(t)).toBe(false);
  });
  it('spots "where did you get my email"', () => {
    for (const t of ['Where did you get my email?', 'How did you get my address?', 'Who gave you my contact details?']) expect(SOURCE_REQUEST.test(t)).toBe(true);
    for (const t of ['Where do you see this going?', 'Did you get my last email?']) expect(SOURCE_REQUEST.test(t)).toBe(false);
  });
});

import { parseBuyer } from './buyer';
describe('parseBuyer', () => {
  it('reads the landing page examples', () => {
    expect(parseBuyer('US logistics firms, 20 to 100 staff, hiring ops leads')).toEqual({ industries: ['Logistics'], sizes: ['11-50', '51-200'], countries: ['United States'], roles: 'ops leads' });
    expect(parseBuyer('US B2B SaaS, 50 to 300 staff, hiring finance or RevOps leads')).toEqual({ industries: ['SaaS', 'Fintech'], sizes: ['11-50', '51-200', '201-1000'], countries: ['United States'], roles: 'finance, RevOps leads' });
    expect(parseBuyer('B2B marketing agencies, 10 to 80 staff, UK and US').countries).toEqual(['United States', 'United Kingdom']);
  });
  it('reads open-ended sizes and leaves unknowns empty', () => {
    expect(parseBuyer('fintechs with 1,000+ employees').sizes).toEqual(['1000+']);
    expect(parseBuyer('clinics under 10 people').sizes).toEqual(['1-10']);
    expect(parseBuyer('companies that need help')).toEqual({ industries: [], sizes: [], countries: [], roles: '' });
    expect(parseBuyer('Series A, raised 10 to 20 million').sizes).toEqual([]); // a range not about staff
  });
});

import { cleanPicks } from './buyer';
describe('cleanPicks', () => {
  it('keeps only offered options and short strings', () => {
    const r = cleanPicks({ industries: ['Logistics', 'Space mining', 'Logistics'], sizes: ['11-50', 'huge'], countries: 'India', titles: '  Head of Ops,\n COO ', roles: 7, sells: 'x'.repeat(500) });
    expect(r).toEqual({ industries: ['Logistics'], sizes: ['11-50'], countries: [], titles: 'Head of Ops, COO', roles: '', sells: 'x'.repeat(200) });
  });
});

describe('mail provider from MX', async () => {
  const { mailHostFromMx } = await import('./mailhosts');
  it('recognises the common hosts and their servers', () => {
    expect(mailHostFromMx(['aspmx.l.google.com.', 'alt1.aspmx.l.google.com'])).toMatchObject({ key: 'google', signIn: 'google', smtpHost: 'smtp.gmail.com', stripSpaces: true });
    expect(mailHostFromMx(['acme-com.mail.protection.outlook.com'])).toMatchObject({ key: 'microsoft', signIn: 'microsoft' });
    expect(mailHostFromMx(['mx.zoho.eu', 'mx2.zoho.eu'])).toMatchObject({ key: 'zoho', smtpHost: 'smtp.zoho.eu', imapHost: 'imap.zoho.eu' });
    expect(mailHostFromMx(['mx.zoho.in'])?.smtpHost).toBe('smtp.zoho.in');
    expect(mailHostFromMx(['smtp.secureserver.net', 'mailstore1.secureserver.net'])?.key).toBe('godaddy');
    expect(mailHostFromMx(['mx1.hostinger.com'])?.key).toBe('hostinger');
    expect(mailHostFromMx(['mx1.privateemail.com'])?.key).toBe('namecheap');
    expect(mailHostFromMx(['in1-smtp.messagingengine.com'])?.key).toBe('fastmail');
  });
  it('does not guess for unknown or look-alike hosts', () => {
    expect(mailHostFromMx(['mail.acme.test'])).toBeNull();
    expect(mailHostFromMx(['google.com.evil.test'])).toBeNull();
    expect(mailHostFromMx([])).toBeNull();
  });
});

describe('sequence and follow-up rules', async () => {
  const { SEQ_PRESETS, stepKindOf, oooReturnDate, addWorkdays, checkEmail } = await import('./index');
  const base = { companyName: 'Acme', domain: 'acme.test', emailStatus: 'valid' as const, emailConfidence: 'high' as const, signature: 'S', postalAddress: 'A', optOutLine: 'O' };

  it('four emails on Day 1, 4, 11, 21; the third starts a new thread', () => {
    const emails = SEQ_PRESETS.email.steps;
    expect(emails.map((s) => s.day + 1)).toEqual([1, 4, 11, 21]);
    expect(emails.map((s) => !!s.sameThread)).toEqual([false, true, false, true]);
    expect(SEQ_PRESETS.mix.steps.filter((s) => s.channel === 'email')).toHaveLength(4);
    expect(Math.min(...SEQ_PRESETS.mix.steps.filter((s) => s.channel === 'linkedin_message').map((s) => s.day))).toBeGreaterThanOrEqual(27);
  });

  it('older saved sequences still get the right kind', () => {
    const old = [{ channel: 'email' as const, day: 0, brief: 'x' }, { channel: 'email' as const, day: 3, brief: 'one new fact', sameThread: true }, { channel: 'email' as const, day: 18, brief: 'Polite close', sameThread: true }];
    expect([0, 1, 2].map((i) => stepKindOf(old, i))).toEqual(['first', 'nudge', 'close']);
  });

  it('a clean close-out passes; chasing does not', () => {
    const close = checkEmail({ ...base, subject: 'same thread reply', stepKind: 'close', body: 'Hi Dana,\nSince I have not heard back, I will assume dispatch is settled for now and close this out. If things shift before peak season, reply here anytime.' });
    expect(close.filter((c) => !c.pass).map((c) => c.id)).toEqual([]);
    const chase = checkEmail({ ...base, subject: 'same thread reply', stepKind: 'nudge', body: 'Hi Dana,\nJust bumping this to the top of your inbox. Did you see my last email about dispatch?' });
    expect(chase.find((c) => c.id === 'human')?.pass).toBe(false);
    const slop = (body: string) => checkEmail({ ...base, subject: 'ops hiring', body: `Hi Dana,\n${body}` }).filter((c) => !c.pass).map((c) => c.id);
    expect(slop('I was so impressed by your recent post about Acme hiring. Teams usually hit handoff trouble then. Worth a look?')).toContain('human');
    expect(slop('Most teams think hiring fixes Acme handoffs. In reality, it usually adds more. Is that on your radar?')).toContain('human');
    expect(slop('Acme is hiring ops leads. That usually means messy handoffs.\n- faster\n- cheaper\nWorth a look?')).toContain('human');
    expect(slop('Acme is hiring ops leads, which usually means messy handoffs. Open to a 15-minute call this week?')).toContain('buzz');
    // The user's own Day 1 example passes every check that the copy controls.
    expect(slop('Saw the listing for a logistics coordinator at Acme in Bengaluru. Teams scaling shipment volume usually hit messy handoffs right before that hire ramps up. Are you sorting that out in-house now, or still looking at options?')).toEqual([]);
  });

  it('reads the return date from out-of-office replies', () => {
    const now = new Date('2026-12-04T10:00:00Z'); // a Friday
    const day = (s: string) => oooReturnDate(s, now)?.toISOString().slice(0, 10);
    expect(day('I am out of the office and will be back on 14 December.')).toBe('2026-12-14');
    expect(day('Returning Monday, limited access to email.')).toBe('2026-12-07');
    expect(day('Out until Jan 5th 2027.')).toBe('2027-01-06');
    expect(day('Away until 2 January')).toBe('2027-01-03');
    expect(day('Thanks for your email, I am travelling.')).toBeUndefined();
    expect(addWorkdays(new Date('2026-12-11T09:00:00Z'), 2).toISOString().slice(0, 10)).toBe('2026-12-15'); // Fri + 2 working days = Tue
  });
});

describe('honest framing instead of one stock word', async () => {
  const { checkEmail } = await import('./index');
  const base = { companyName: 'Acme', domain: 'acme.test', emailStatus: 'valid' as const, emailConfidence: 'high' as const, signature: 'S', postalAddress: 'A', optOutLine: 'O', subject: 'dispatch spreadsheets' };
  const cause = (line: string) => checkEmail({ ...base, body: `Hi Dana,\nSaw Acme is moving dispatch off spreadsheets before peak. ${line} Is that already picked?` }).find((c) => c.id === 'cause')?.pass;
  it('accepts many honest ways in, not just "usually"', () => {
    expect(cause('The hard bit tends to be keeping drivers on one view.')).toBe(true);
    expect(cause('The next thing on the ops desk is the handoff between shifts.')).toBe(true);
    expect(cause('That can mean two systems running through the busiest weeks.')).toBe(true);
    expect(cause('Teams in that spot hit routing gaps first.')).toBe(true);
  });
  it('still wants some line about what it means for them', () => {
    expect(cause('We sell dispatch software.')).toBe(false);
  });
});

describe('signed ids (calendar push)', () => {
  it('accepts our own signature and nothing else', async () => {
    process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64');
    const { signId, verifySigned } = await import('./crypto');
    const v = signId('cal', 'ws-1');
    expect(verifySigned('cal', v)).toBe('ws-1');
    expect(verifySigned('cal', v.replace('ws-1', 'ws-2'))).toBeNull();
    expect(verifySigned('other', v)).toBeNull();
    expect(verifySigned('cal', 'ws-1')).toBeNull();
    expect(verifySigned('cal', null)).toBeNull();
  });
});
