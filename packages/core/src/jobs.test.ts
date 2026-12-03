import { describe, expect, it } from 'vitest';
import { hiringSurge, jobFamily, jobSignals, matchesRoles, newLocations, stackMentions } from './scoring';

const now = new Date('2026-12-01T00:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const job = (title: string, text = '') => ({ id: title, title, text, firstSeen: daysAgo(3), postedAt: daysAgo(3) });

describe('job-post signals', () => {
  it('finds ERP rollouts and manual-work pain in back-office posts', () => {
    const s = jobSignals(job('Senior Accountant', 'Support our upcoming NetSuite implementation. Today the team relies on manual reconciliation across three systems.'), { competitors: [], roles: [], now });
    expect(s.map((x) => x.subtype)).toEqual(expect.arrayContaining(['MIGRATION', 'PROCESS_PAIN']));
  });
  it('does not call "Excel skills" pain', () => {
    const s = jobSignals(job('Staff Accountant', 'Strong Excel skills required.'), { competitors: [], roles: [], now });
    expect(s.some((x) => x.subtype === 'PROCESS_PAIN')).toBe(false);
  });
  it('matches finance role aliases', () => {
    expect(matchesRoles('Accounts Payable Specialist', ['AP'])).toBe(true);
    expect(matchesRoles('FP&A Manager', ['financial planning'])).toBe(true);
  });
});

describe('stack mentions', () => {
  it('names systems and needs context for everyday words', () => {
    expect(stackMentions('Experience with NetSuite and Salesforce; advanced Excel skills.')).toEqual(expect.arrayContaining(['NetSuite', 'Salesforce', 'Microsoft Excel']));
    expect(stackMentions('Our sage advice: ramp up quickly.')).toEqual([]);
  });
});

describe('hiring surge', () => {
  it('fires on 3+ new roles in one function', () => {
    const jobs = ['AP Specialist', 'Senior Accountant', 'Payroll Analyst', 'Forklift Driver'].map((t) => ({ title: t, seenAt: daysAgo(5) }));
    expect(hiringSurge(jobs, 40, now)?.family).toBe('finance');
  });
  it('stays quiet for a steady board', () => {
    expect(hiringSurge([{ title: 'Driver', seenAt: daysAgo(4) }, { title: 'Clerk', seenAt: daysAgo(60) }], 30, now)).toBeNull();
  });
  it('sorts titles into families', () => expect(jobFamily('Demand Planner')).toBe('operations'));
});

describe('new locations', () => {
  it('reports a city never posted before, given enough history', () => {
    expect(newLocations(['El Paso, TX', 'Houston, TX'], ['Houston, TX', 'Dallas, TX'])).toEqual(['El Paso, TX']);
    expect(newLocations(['El Paso, TX'], ['Houston, TX'])).toEqual([]);
  });
});
