import { describe, expect, it } from 'vitest';
import { openSlots } from './calendar';

describe('openSlots', () => {
  // Thursday 3 Dec 2026, 09:00 in Kolkata.
  const from = new Date('2026-12-03T03:30:00Z');
  const o = { tz: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, from };
  it('three working days, skipping the weekend, morning then afternoon, in the user\'s time zone', () => {
    const s = openSlots([], o).map((d) => d.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit' }));
    expect(s).toEqual(['Fri 10:00', 'Mon 14:00', 'Tue 10:00']);
  });
  it('steps around busy blocks', () => {
    const busy = [{ start: '2026-12-04T04:30:00Z', end: '2026-12-04T05:30:00Z' }]; // Fri 10:00–11:00 IST
    const first = openSlots(busy, { ...o, count: 1 })[0]!;
    expect(first.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit' })).toBe('Fri 14:00');
  });
  it('respects a short sending window', () => {
    expect(openSlots([], { ...o, startHour: 15, endHour: 16 }).every((d) => d.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit' }) === '15')).toBe(true);
  });
});
