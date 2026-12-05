import { describe, expect, it } from 'vitest';
import { PLANS, nofitSwapCap, planLimits } from './plans';

describe('plans', () => {
  it('matches the December 2026 pricing', () => {
    expect([PLANS.starter.usd, PLANS.pro.usd, PLANS.agency.usd]).toEqual([69, 179, 399]);
    expect([PLANS.trial.month, PLANS.starter.month, PLANS.pro.month, PLANS.agency.month]).toEqual([50, 250, 650, 1600]);
    expect([PLANS.trial.lookupCredits, PLANS.starter.lookupCredits, PLANS.pro.lookupCredits, PLANS.agency.lookupCredits]).toEqual([25, 500, 1500, 4000]);
  });
  it('gates autopilot and re-tuning to Pro and Scale', () => {
    expect(PLANS.starter.autopilot || PLANS.starter.retune).toBe(false);
    expect(PLANS.pro.autopilot && PLANS.pro.retune && PLANS.agency.autopilot).toBe(true);
  });
  it('caps not-a-fit swaps', () => {
    expect(nofitSwapCap('trial')).toBe(5);
    expect(nofitSwapCap('starter')).toBe(25);
    expect(nofitSwapCap('pro')).toBe(65);
    expect(nofitSwapCap('agency')).toBe(160);
    expect(nofitSwapCap('starter', { opportunities: 1 })).toBe(50);
    expect(planLimits('starter', { opportunities: 1 }).month).toBe(500);
  });
});

describe('plan limits match the published pricing', () => {
  it.each([
    ['starter', 250, 500, 2, 1],
    ['pro', 650, 1500, 4, 3],
    ['agency', 1600, 4000, 10, 10],
  ] as const)('%s', (k, month, lookups, mailboxes, seats) => {
    const l = planLimits(k, {});
    expect([l.month, l.lookupCredits, l.mailboxes, l.seats]).toEqual([month, lookups, mailboxes, seats]);
  });
});
