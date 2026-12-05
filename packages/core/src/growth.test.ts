import { describe, expect, it } from 'vitest';
import { bannedIn, checkEmail } from './checks';
import { flagOn, flagsFor, founderEmail, healthScore, mrrOf, nudgeFor, trialStatus, upgradeSignal, usageChange, type WsFacts } from './growth';

const NOW = Date.parse('2026-12-05T10:00:00Z');
const d = (days: number) => new Date(NOW - days * 86_400_000);
const base = (o: Partial<WsFacts> = {}): WsFacts => ({
  id: 'w', name: 'Acme', plan: 'trial', paying: false, trialEndsAt: d(-10), createdAt: d(4), addons: {}, lastSeen: d(0),
  daily: Array(15).fill(2), billingViews14: 0, lastBillingView: null, mailboxes: 1, sentTotal: 30, sent14: 30, replies14: 2, meetings30: 0,
  bounced14: 0, companiesUsed: 10, lookupsUsed: 0, packsBought: 0, seatsUsed: 1, ...o,
});

describe('health score', () => {
  it('rewards use and results', () => {
    const h = healthScore(base({ meetings30: 2, replies14: 4, daily: Array(15).fill(3) }), NOW);
    expect(h.score).toBe(100);
    expect(h.band).toBe('healthy');
  });
  it('flags absence and bounces', () => {
    const h = healthScore(base({ lastSeen: d(9), mailboxes: 0, sent14: 40, bounced14: 4, replies14: 0, daily: Array(15).fill(0) }), NOW);
    expect(h.band).toBe('risk');
    expect(h.reasons).toEqual(expect.arrayContaining(['Not seen for 9 days', 'No mailbox connected', '10% of emails bounced']));
  });
});

describe('trial status', () => {
  it('billing views make a trial hot even if quiet', () => {
    const t = trialStatus(base({ billingViews14: 2, lastBillingView: d(0), sentTotal: 0, sent14: 0, lastSeen: d(4) }), NOW)!;
    expect(t.stage).toBe('hot');
    expect(t.reasons[0]).toMatch(/Looked at billing 2×/);
  });
  it('stuck trials are at risk', () => {
    const t = trialStatus(base({ mailboxes: 0, sentTotal: 0, sent14: 0, replies14: 0, lastSeen: d(3) }), NOW)!;
    expect(t.stage).toBe('risk');
    expect(t.reasons).toEqual(['No mailbox connected', 'Hasn’t sent an email', 'Not seen for 3 days']);
  });
  it('paid workspaces have no trial status', () => {
    expect(trialStatus(base({ plan: 'pro', paying: true }), NOW)).toBeNull();
  });
});

describe('upgrade signal', () => {
  it('starter near its limits points to Pro', () => {
    const u = upgradeSignal(base({ plan: 'starter', paying: true, companiesUsed: 240, lookupsUsed: 480, packsBought: 1 }))!;
    expect(u.to).toBe('pro');
    expect(u.reasons[0]).toBe('Used 96% of 250 companies this month');
  });
  it('paying for add-ons close to the next plan price says so', () => {
    const u = upgradeSignal(base({ plan: 'starter', paying: true, addons: { opportunities: 2, mailbox: 2 } }))!;
    expect(u.reasons.some((r) => r.includes('Pro is $179'))).toBe(true);
  });
  it('Scale and quiet workspaces get none', () => {
    expect(upgradeSignal(base({ plan: 'agency', paying: true, companiesUsed: 1600 }))).toBeNull();
    expect(upgradeSignal(base({ plan: 'pro', paying: true, mailboxes: 1 }))).toBeNull();
  });
});

describe('usage change', () => {
  it('spike and drop', () => {
    expect(usageChange(base({ daily: [...Array(13).fill(4), 2, 30] }))?.kind).toBe('spike');
    expect(usageChange(base({ daily: [...Array(12).fill(8), 0, 0, 0] }))?.kind).toBe('drop');
    expect(usageChange(base())).toBeNull();
  });
});

describe('nudge', () => {
  it('trial ending first, then limits', () => {
    expect(nudgeFor({ plan: 'trial', trialLeft: 2, used: 10, limit: 50, credits: 20, creditsTotal: 25, meetings30: 1 })?.text).toMatch(/ends in 2 days.*1 meeting/);
    expect(nudgeFor({ plan: 'trial', trialLeft: 8, used: 10, limit: 50, credits: 20, creditsTotal: 25 })).toBeNull();
    expect(nudgeFor({ plan: 'starter', trialLeft: null, used: 230, limit: 250, credits: 400, creditsTotal: 500 })?.cta).toBe('See Pro');
    expect(nudgeFor({ plan: 'pro', trialLeft: null, used: 10, limit: 650, credits: 100, creditsTotal: 1500 })?.text).toMatch(/Only 100 lookups/);
    expect(nudgeFor({ plan: 'agency', trialLeft: null, used: 1600, limit: 1600, credits: 0, creditsTotal: 4000 })).toBeNull();
  });
});

describe('founder emails, mrr, flags, rules', () => {
  it('drafts read as a person', () => {
    const e = founderEmail('convert', { first: 'Ann', company: 'Acme', reasons: [], daysLeft: 2, founder: 'Akash' });
    expect(e.subject).toBe('your trial, 2 days left');
    expect(e.body).toMatch(/^Hi Ann,/);
    expect((e.body.match(/\?/g) ?? []).length).toBe(1);
  });
  it('mrr counts only paid add-ons on a live subscription', () => {
    expect(mrrOf({ plan: 'pro', billingSubscriptionId: 's', addons: { mailbox: 2 }, bonus: { mailbox: 1 } })).toBe(179 + 8); // one paid mailbox at $8; the other is a free extra
    expect(mrrOf({ plan: 'pro', billingSubscriptionId: null, addons: {} })).toBe(0);
  });
  it('flags', () => {
    const f = { beta: { workspaces: ['a'] }, all: { all: true } };
    expect(flagOn(f, 'beta', 'a')).toBe(true);
    expect(flagOn(f, 'beta', 'b')).toBe(false);
    expect(flagsFor(f, 'b')).toEqual(['all']);
  });
  it('blocked words and custom limits', () => {
    expect(bannedIn('We can Boost revenue', ['boost', 'ai'])).toEqual(['boost']);
    expect(bannedIn('said again', ['ai'])).toEqual([]);
    const body = 'Hi Ann,\n\nSaw Acme raised $5m. That usually means hiring sales next. Worth a chat about it?';
    const r = checkEmail({ companyName: 'Acme', domain: 'acme.com', emailStatus: 'valid', subject: 'acme raise', body, rules: { banned: ['chat'], maxWords: 10 } });
    expect(r.find((c) => c.id === 'banned')?.pass).toBe(false);
    expect(r.find((c) => c.id === 'length')?.label).toMatch(/Under 10 words/);
    expect(checkEmail({ companyName: 'Acme', domain: 'acme.com', emailStatus: 'valid', subject: 'acme raise', body }).some((c) => c.id === 'banned')).toBe(false);
  });
});

describe('costs', () => {
  it('estimates, then shares the real bill by usage', async () => {
    const { costOf, DEFAULT_COSTS } = await import('./growth');
    const u = { ai: 100, email: 10, phone: 2, fit: 100, credits: 30 };
    expect(costOf(u, DEFAULT_COSTS).usd).toBeCloseTo(100 * 0.01 + 10 * 0.03 + 2 * 0.3 + 100 * 0.005);
    const r = costOf(u, DEFAULT_COSTS, { anthropicUsd: 40, leadmagicUsd: 20, aiUnitsAll: 800, creditsAll: 120 });
    expect(r).toEqual({ usd: 40 * 200 / 800 + 20 * 30 / 120, real: true });
  });
});
