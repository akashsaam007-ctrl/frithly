import { and, contacts, count, credits, db, enrollments, eq, gte, inArray, like, lt, mailboxes, messages, opportunities, tasks } from '@frithly/db';
import { ERASE_REQUEST, GLOBAL_SUPPRESS, SOURCE_REQUEST, STOP_AND_DNC, addDays, addWorkdays, oooReturnDate, quickClassify, sourceText, type ReplyClass } from '@frithly/core';
import { checkSendingDomain, classifyReply, fetchInbox, stripQuoted, type InMail, type MailboxRow } from '@frithly/engine';
import { countSource } from '../email';
import { erasePerson, log, suppress } from '../lib';

/** Auto-replies saying the person no longer works there. */
export const LEFT = /\b(no longer (with|at|employed|works? (at|for|here))|(has|have) (now )?left (the|our) (company|organi[sz]ation|business|firm|team)|is no longer (with|at|part of|employed))\b/i;

export async function pollAll() {
  // A lookup hold whose job never finished (crash, lost job) is given back after two hours.
  await db.delete(credits).where(and(like(credits.reason, 'Looking up:%'), lt(credits.at, new Date(Date.now() - 2 * 3_600_000)))).catch(() => undefined);
  // Paused mailboxes stop sending, not listening: replies to emails already sent must still arrive.
  const list = await db.select().from(mailboxes).where(inArray(mailboxes.status, ['active', 'paused']));
  for (const mb of list) {
    try {
      await pollMailbox(mb);
    } catch (err) {
      log('poll', 'mailbox failed', { mailbox: mb.email, error: (err as Error).message });
      await db.update(mailboxes).set({ lastError: (err as Error).message.slice(0, 300) }).where(eq(mailboxes.id, mb.id));
    }
  }
  // After replies are in, so a slow DNS lookup never delays them.
  for (const mb of list) await checkDns(mb).catch((err) => log('poll', 'dns check failed', { mailbox: mb.email, error: String(err) }));
}

/** Re-read the sending domain's SPF / DKIM / DMARC every 6 hours; sending caps follow it (mailboxCap). */
export async function checkDns(mb: typeof mailboxes.$inferSelect, force = false) {
  if (!force && mb.dns && Date.now() - new Date(mb.dns.at).getTime() < 6 * 3_600_000) return mb.dns;
  const domain = mb.email.split('@')[1]!;
  const dns = await checkSendingDomain(mb.email);
  if (!dns) return mb.dns; // DNS unreadable right now: keep the last result, try again next poll
  await db.update(mailboxes).set({ dns }).where(eq(mailboxes.id, mb.id));
  // Tell the user once when sending stops for this reason.
  if (!dns.spf && !dns.dkim && (!mb.dns || mb.dns.spf || mb.dns.dkim)) {
    await db.insert(tasks).values({ workspaceId: mb.workspaceId, type: 'custom', title: `Sending from ${mb.email} is on hold: set up SPF or DKIM`,
      note: `${domain} has neither SPF nor DKIM, so Gmail, Yahoo and Outlook would reject or junk these emails. Open Outreach → Mailboxes → Domain setup for the exact records. Sending resumes on its own within 6 hours of the records going live.` });
  }
  return dns;
}

async function pollMailbox(mb: typeof mailboxes.$inferSelect) {
  const { mails, cursor, polledAt, newSecretEnc } = await fetchInbox(mb as unknown as MailboxRow);
  await handleIncoming(mb, mails);
  await db.update(mailboxes).set({ imapCursor: cursor, lastPolledAt: polledAt, lastError: mb.status === 'paused' ? mb.lastError : null, ...(newSecretEnc ? { secretEnc: newSecretEnc } : {}) }).where(eq(mailboxes.id, mb.id));
}

/** Match incoming mail to our outreach, classify it, and act (stop, do-not-contact, global opt-out). */
export async function handleIncoming(mb: typeof mailboxes.$inferSelect, mails: InMail[]) {
  for (const m of mails) {
    if (m.from.toLowerCase() === mb.email.toLowerCase()) continue;
    const [dupe] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.workspaceId, mb.workspaceId), eq(messages.messageId, m.messageId)));
    if (dupe) continue;

    // Match to one of our sent emails by thread headers, then by sender address.
    const ids = [m.inReplyTo, ...m.references].filter(Boolean) as string[];
    let enrollmentId: string | null = null;
    if (ids.length) {
      const [hit] = await db.select({ e: messages.enrollmentId }).from(messages).where(and(eq(messages.workspaceId, mb.workspaceId), eq(messages.direction, 'out'), inArray(messages.messageId, ids))).limit(1);
      enrollmentId = hit?.e ?? null;
    }
    if (!enrollmentId) {
      const [hit] = await db.select({ e: messages.enrollmentId }).from(messages).where(and(eq(messages.workspaceId, mb.workspaceId), eq(messages.direction, 'out'), eq(messages.toAddr, m.from.toLowerCase()))).limit(1);
      enrollmentId = hit?.e ?? null;
    }
    const fresh = stripQuoted(m.text);
    let cls: ReplyClass = quickClassify(m.subject, fresh);
    // Bounces come from the mail system; find which of our recipients failed.
    let target = m.from.toLowerCase();
    if (cls === 'bounce') {
      const addrs = [...new Set((m.text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? []).map((a) => a.toLowerCase()))];
      if (addrs.length) {
        const [hit] = await db.select({ e: messages.enrollmentId, to: messages.toAddr }).from(messages).where(and(eq(messages.workspaceId, mb.workspaceId), eq(messages.direction, 'out'), inArray(messages.toAddr, addrs))).limit(1);
        if (hit) { enrollmentId = hit.e; target = hit.to; }
      }
    }
    if (!enrollmentId) continue; // not a reply to our outreach; leave the person's inbox alone
    if (cls === 'other') cls = await classifyReply(fresh);

    await db.insert(messages).values({
      workspaceId: mb.workspaceId, enrollmentId, mailboxId: mb.id, direction: 'in', messageId: m.messageId, providerId: m.providerId,
      inReplyTo: m.inReplyTo, fromAddr: m.from.toLowerCase(), toAddr: m.to, subject: m.subject, body: m.text.slice(0, 20000), classification: cls, at: m.at,
    }).onConflictDoNothing();

    const [e] = await db.select().from(enrollments).where(eq(enrollments.id, enrollmentId));
    if (!e) continue;
    // "Delete my data": erase them everywhere, keep them off every list for good, tell the user.
    if (ERASE_REQUEST.test(fresh)) {
      await erasePerson(target);
      await db.update(opportunities).set({ status: 'lost' }).where(eq(opportunities.id, e.opportunityId));
      await db.insert(tasks).values({ workspaceId: mb.workspaceId, opportunityId: e.opportunityId, type: 'custom', title: 'A recipient asked to delete their data: done', note: 'Their details were deleted from Frithly and they won’t be contacted again by anyone using Frithly. No reply is needed; if you want to confirm, a short “Done, you won’t hear from us again” is enough.' });
      log('poll', 'erasure request handled', { mailbox: mb.email });
      continue;
    }
    // "Dana has left the company" auto-replies: the mailbox still exists, but the person is gone.
    if (LEFT.test(fresh)) {
      await db.update(contacts).set({ emailStatus: 'invalid', emailConfidence: 'low' }).where(and(eq(contacts.workspaceId, mb.workspaceId), eq(contacts.email, target)));
      await db.update(enrollments).set({ status: 'stopped', stoppedReason: 'left the company', nextRunAt: null }).where(eq(enrollments.id, e.id));
      await db.insert(tasks).values({ workspaceId: mb.workspaceId, opportunityId: e.opportunityId, type: 'custom', title: `${target} has left the company: pick someone else`, note: fresh.slice(0, 300) });
      log('poll', 'left company', { mailbox: mb.email });
      continue;
    }
    if (cls === 'out_of_office') {
      // Pause the clock: resume 2 working days after the date they say they're back, or in 5 days if they don't say.
      const back = oooReturnDate(fresh);
      if (e.status === 'active' && e.nextRunAt) {
        const resume = back ? addWorkdays(back, 2) : addDays(e.nextRunAt, 5);
        if (resume > e.nextRunAt) await db.update(enrollments).set({ nextRunAt: resume }).where(eq(enrollments.id, e.id));
      }
      continue;
    }
    // Any real reply stops the sequence.
    await db.update(enrollments).set({ status: 'stopped', stoppedReason: `reply: ${cls}`, nextRunAt: null }).where(eq(enrollments.id, e.id));
    const status = cls === 'meeting' ? 'meeting' : STOP_AND_DNC.includes(cls) ? 'lost' : 'replied';
    await db.update(opportunities).set({ status }).where(eq(opportunities.id, e.opportunityId));
    if (STOP_AND_DNC.includes(cls)) {
      await suppress(mb.workspaceId, target, cls, GLOBAL_SUPPRESS.includes(cls));
      if (cls === 'bounce') {
        const bounced = await db.update(contacts).set({ emailStatus: 'invalid', emailConfidence: 'low' }).where(and(eq(contacts.workspaceId, mb.workspaceId), eq(contacts.email, target))).returning({ id: contacts.id, source: contacts.source });
        // Counts against whoever found the address; a source that bounces too often moves to the back of the line.
        if (bounced[0]) await countSource(bounced[0].source, 'bounced');
        await checkMailboxHealth(mb);
        // Refund the lookup credit if this email was paid for, once.
        for (const b of bounced) {
          const tag = `[contact:${b.id}]`;
          const rows = await db.select().from(credits).where(and(eq(credits.workspaceId, mb.workspaceId), like(credits.reason, `%${tag}%`)));
          if (rows.some((r) => r.delta < 0) && !rows.some((r) => r.delta > 0)) await db.insert(credits).values({ workspaceId: mb.workspaceId, delta: 1, reason: `Email bounced · credit returned ${tag}` });
        }
      }
    }
    if (cls === 'later') {
      await db.insert(tasks).values({ workspaceId: mb.workspaceId, opportunityId: e.opportunityId, type: 'custom', title: `Check back with ${m.from}`, note: fresh.slice(0, 300), dueAt: addDays(new Date(), 30) });
    }
    // "Where did you get my email?": the footer promises an answer, so hand the user one ready to send.
    if (SOURCE_REQUEST.test(fresh)) {
      const [ct] = await db.select({ source: contacts.source, name: contacts.name }).from(contacts).where(and(eq(contacts.workspaceId, mb.workspaceId), eq(contacts.email, target)));
      await db.insert(tasks).values({ workspaceId: mb.workspaceId, opportunityId: e.opportunityId, type: 'custom', title: `${ct?.name ?? target} asked where you found their details`, note: `Suggested reply: “Fair question. I found your name and role on your company’s website. ${sourceText(ct?.source)} If you’d rather I deleted your details, just say so.”` });
    }
    log('poll', 'reply', { mailbox: mb.email, cls });
  }
}

/** Bounces above this share of the last 7 days' sends (after enough sends) pause the mailbox before providers start filtering it. */
export const BOUNCE_PAUSE = { rate: 0.05, minSent: 20, days: 7 };

export async function checkMailboxHealth(mb: typeof mailboxes.$inferSelect) {
  if (mb.status !== 'active') return;
  const since = new Date(Date.now() - BOUNCE_PAUSE.days * 86_400_000);
  const [{ sent }] = await db.select({ sent: count() }).from(messages).where(and(eq(messages.mailboxId, mb.id), eq(messages.direction, 'out'), gte(messages.at, since)));
  const [{ bounced }] = await db.select({ bounced: count() }).from(messages).where(and(eq(messages.mailboxId, mb.id), eq(messages.direction, 'in'), eq(messages.classification, 'bounce'), gte(messages.at, since)));
  if (sent < BOUNCE_PAUSE.minSent || bounced / sent <= BOUNCE_PAUSE.rate) return;
  const why = `Paused automatically: ${bounced} of ${sent} emails bounced in the last ${BOUNCE_PAUSE.days} days. Too many bounces hurt your domain's reputation. Check the bounced addresses, then resume.`;
  await db.update(mailboxes).set({ status: 'paused', lastError: why }).where(eq(mailboxes.id, mb.id));
  await db.insert(tasks).values({ workspaceId: mb.workspaceId, type: 'custom', title: `${mb.email} paused: too many bounces`, note: why });
  log('poll', 'mailbox paused for bounces', { mailbox: mb.email, sent, bounced });
}
