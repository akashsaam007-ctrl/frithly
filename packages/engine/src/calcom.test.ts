import { afterEach, describe, expect, it, vi } from 'vitest';
import { calcomMeetings, calendlyMeetings } from './integrations';

afterEach(() => vi.unstubAllGlobals());

describe('Cal.com bookings', () => {
  it('merges new and changed bookings, drops cancelled ones, keeps the video link, sends the version header', async () => {
    const seen: { url: string; h: Record<string, string> }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, h: init.headers });
      const a = { uid: 'b1', title: 'Intro', start: '2026-12-10T09:00:00Z', end: '2026-12-10T09:30:00Z', status: 'accepted', location: 'https://app.cal.com/video/x', attendees: [{ email: 'Jo@Acme.com' }] };
      const c = { uid: 'b2', start: '2026-12-11T09:00:00Z', status: 'cancelled', attendees: [{ email: 'x@y.com' }] };
      return Response.json({ status: 'success', data: url.includes('afterCreatedAt') ? [a, c] : [a] });
    }));
    const m = await calcomMeetings('cal_live_abc', new Date('2026-12-01T00:00:00Z'));
    expect(m).toEqual([{ id: 'b1', start: '2026-12-10T09:00:00Z', end: '2026-12-10T09:30:00Z', title: 'Intro', emails: ['jo@acme.com'], join: 'https://app.cal.com/video/x' }]);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.h).toMatchObject({ Authorization: 'Bearer cal_live_abc', 'cal-api-version': '2026-05-01' });
  });
});

describe('Calendly events', () => {
  it('carry the end time and the join link', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/invitees')
      ? Response.json({ collection: [{ email: 'Ann@Q.io' }] })
      : Response.json({ collection: [{ uri: 'https://api.calendly.com/scheduled_events/E1', name: '30 min', start_time: '2026-12-10T09:00:00Z', end_time: '2026-12-10T09:30:00Z', location: { join_url: 'https://zoom.us/j/1' } }] })));
    expect(await calendlyMeetings('t', 'u')).toEqual([{ id: 'https://api.calendly.com/scheduled_events/E1', start: '2026-12-10T09:00:00Z', end: '2026-12-10T09:30:00Z', title: '30 min', emails: ['ann@q.io'], join: 'https://zoom.us/j/1' }]);
  });
});
