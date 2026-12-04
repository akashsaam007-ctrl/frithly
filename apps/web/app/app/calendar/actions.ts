'use server';
import { revalidatePath } from 'next/cache';
import { openSlots } from '@frithly/engine';
import { and, companies, contacts, db, deals, enrollments, eq, eventLog, inArray, meetings, messages, opportunities, tasks } from '@/lib/db';
import { requireWorkspace, type WS } from '@/lib/auth';
import { tzOf } from '@/lib/ctx';
import { busyBlocks, calendarOf, sendInviteVia } from '@/lib/calendar';

type R = Promise<{ msg?: string; err?: string }>;
const OUTCOMES = ['held', 'no_show', 'rescheduled', 'won', 'lost'] as const;
type Outcome = (typeof OUTCOMES)[number];

async function moveDeal(ws: WS, oppId: string, companyId: string, stage: 'Meeting' | 'Won' | 'Lost', note: string, value?: number) {
  const v = value !== undefined ? { valueUsd: value } : {};
  await db.insert(deals).values({ workspaceId: ws.id, companyId, opportunityId: oppId, stage, note, ...v })
    .onConflictDoUpdate({ target: [deals.workspaceId, deals.companyId], set: { stage, updatedAt: new Date(), ...v } });
  await db.update(opportunities).set({ status: stage === 'Won' ? 'won' : stage === 'Lost' ? 'lost' : 'meeting' }).where(eq(opportunities.id, oppId));
}

/** After the call: Held, No-show, Rescheduled, Won or Lost. Won and Lost move the deal; a no-show adds a follow-up task. */
export async function meetingOutcome(id: string, outcome: Outcome, value?: number): R {
  const { ws } = await requireWorkspace();
  if (!OUTCOMES.includes(outcome)) return { err: 'Pick an outcome.' };
  const size = Math.round(Number(value));
  if (outcome === 'won' && (!Number.isFinite(size) || size <= 0)) return { err: 'Add the deal size to mark it won.' };
  const [x] = await db.select({ m: meetings, o: opportunities, c: companies, ct: contacts }).from(meetings)
    .innerJoin(opportunities, eq(opportunities.id, meetings.opportunityId)).innerJoin(companies, eq(companies.id, opportunities.companyId))
    .leftJoin(contacts, eq(contacts.id, opportunities.contactId)).where(and(eq(meetings.id, id), eq(meetings.workspaceId, ws.id)));
  if (!x) return { err: 'Meeting not found.' };
  await db.update(meetings).set({ outcome }).where(eq(meetings.id, id));
  if (outcome === 'won') await moveDeal(ws, x.o.id, x.c.id, 'Won', 'Won after the meeting', Math.min(size, 2_000_000_000));
  if (outcome === 'lost') await moveDeal(ws, x.o.id, x.c.id, 'Lost', 'Lost after the meeting');
  if (outcome === 'no_show') await db.insert(tasks).values({ workspaceId: ws.id, opportunityId: x.o.id, type: 'custom', title: `${x.ct?.name ?? x.c.name} missed the meeting: offer a new time`, note: `“${x.m.title}”. A short, friendly note with two new times usually works.` });
  revalidatePath('/app/calendar');
  const label = { held: 'Marked as held', no_show: 'Marked as a no-show. A task to offer a new time is in Tasks', rescheduled: 'Marked as rescheduled', won: `${x.c.name} won, worth $${size.toLocaleString('en-US')}`, lost: `${x.c.name} moved to Lost` }[outcome];
  return { msg: `${label}.` };
}

const fmtSlot = (d: Date, tz: string) => d.toLocaleString('en-US', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const tzName = (tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? tz;

/** Three open times from the user's calendar, inside their sending hours, as lines to paste into a reply. */
export async function suggestTimes(): Promise<{ err?: string; text?: string; slots?: { iso: string; label: string }[]; checked?: boolean }> {
  const { ws } = await requireWorkspace();
  const tz = tzOf(ws), s = ws.sending;
  const from = new Date(), to = new Date(Date.now() + 12 * 86_400_000);
  const busy = calendarOf(ws) ? await busyBlocks(ws, from, to) : null;
  const slots = openSlots(busy ?? [], { tz, days: s?.days?.length ? s.days : [1, 2, 3, 4, 5], startHour: s?.startHour ?? 9, endHour: s?.endHour ?? 17, minutes: 30, count: 3 });
  if (!slots.length) return { err: 'No open 30-minute slots in your sending hours over the next two weeks.' };
  const lines = slots.map((d) => `• ${fmtSlot(d, tz)}`).join('\n');
  return {
    text: `Would one of these work for a 30-minute call? (${tzName(tz)})\n${lines}`,
    slots: slots.map((d) => ({ iso: d.toISOString(), label: d.toLocaleString('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }) })),
    checked: !!busy,
  };
}

/**
 * Sends a calendar invite for a slot to the person who replied, from the connected calendar (with a Meet or Teams link),
 * then treats it as a booked meeting: saved, follow-ups stopped, deal at Meeting.
 */
export async function sendInvite(replyId: string, iso: string): R {
  const { ws, user } = await requireWorkspace();
  const c = calendarOf(ws);
  if (!c) return { err: 'Connect Google or Outlook Calendar in Integrations to send invites.' };
  if (!c.write) return { err: 'Your Google Calendar is connected read-only. Sign in again in Integrations to send invites.' };
  const start = new Date(iso);
  if (isNaN(+start) || start < new Date()) return { err: 'That time has passed. Suggest times again.' };
  const [x] = await db.select({ m: messages, o: opportunities, c: companies, ct: contacts }).from(messages)
    .innerJoin(enrollments, eq(enrollments.id, messages.enrollmentId)).innerJoin(opportunities, eq(opportunities.id, enrollments.opportunityId))
    .innerJoin(companies, eq(companies.id, opportunities.companyId)).leftJoin(contacts, eq(contacts.id, opportunities.contactId))
    .where(and(eq(messages.id, replyId), eq(messages.workspaceId, ws.id)));
  if (!x) return { err: 'Reply not found.' };
  const attendee = (x.ct?.email ?? x.m.fromAddr).toLowerCase();
  const who = x.ct?.name?.split(' ')[0];
  let made;
  try {
    made = await sendInviteVia(ws, { title: `${ws.name} <> ${x.c.name}${who ? ` (${who})` : ''}`, start, end: new Date(start.getTime() + 30 * 60_000), attendee, tz: tzOf(ws),
      description: `Booked from our email thread. Sent by ${user.name ?? user.email}.` });
  } catch (e) {
    return { err: `The calendar didn’t accept the invite: ${(e as Error).message}` };
  }
  if (!made) return { err: 'Couldn’t send the invite.' };
  const { kind, m } = made;
  await db.insert(meetings).values({ workspaceId: ws.id, opportunityId: x.o.id, provider: kind, extId: m.id, title: m.title, startsAt: new Date(m.start || iso), endsAt: m.end ? new Date(m.end) : null, joinUrl: m.join ?? null, attendee }).onConflictDoNothing();
  // The calendar sync will see this event too: claim it, so it isn't booked twice.
  await db.insert(eventLog).values({ workspaceId: ws.id, key: `cal:${kind}:${m.id}` }).onConflictDoNothing();
  await moveDeal(ws, x.o.id, x.c.id, 'Meeting', 'Invite sent from Frithly');
  await db.update(enrollments).set({ status: 'stopped', stoppedReason: 'meeting booked', nextRunAt: null }).where(and(eq(enrollments.opportunityId, x.o.id), inArray(enrollments.status, ['active', 'paused', 'waiting_mailbox'])));
  revalidatePath('/app/inbox'); revalidatePath('/app/calendar');
  return { msg: `Invite sent to ${attendee} for ${fmtSlot(start, tzOf(ws))}${m.join ? ', with a video link' : ''}. It’s in Calendar.` };
}
