import { describe, expect, it } from 'vitest';
import { evaluate, tuneSubtypes } from './scoring';

describe('learning from outcomes', () => {
  const outcomes = [
    ...Array.from({ length: 10 }, () => ({ subtypes: ['NEW_LEADER'], good: true })),
    ...Array.from({ length: 10 }, () => ({ subtypes: ['LAUNCH'], good: false })),
    ...Array.from({ length: 3 }, () => ({ subtypes: ['FUNDING'], good: false })),
  ];
  const m = tuneSubtypes(outcomes);
  it('raises signals that lead to replies and lowers ones that lead to rejections', () => {
    expect(m.NEW_LEADER).toBeGreaterThan(1);
    expect(m.LAUNCH).toBeLessThan(1);
  });
  it('stays within ×0.6–×1.5 and ignores subtypes with too few outcomes', () => {
    expect(m.NEW_LEADER).toBeLessThanOrEqual(1.5);
    expect(m.LAUNCH).toBeGreaterThanOrEqual(0.6);
    expect(m.FUNDING).toBeUndefined();
  });
  it('applies multipliers when scoring', () => {
    const now = new Date('2026-12-01');
    const sig = [{ subtype: 'NEW_LEADER' as const, eventDate: now, verified: true }];
    expect(evaluate(sig, { now, multipliers: { NEW_LEADER: 1.5 } }).score).toBeGreaterThan(evaluate(sig, { now }).score);
  });
});
