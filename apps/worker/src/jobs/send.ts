import {
  and, asc, desc, gt, ne, or, companies, contacts, db, drafts, enrollments, eq, isNotNull, isNull, lte, mailboxes, messages, opportunities, sequences, signals, tasks, users, workspaces,
} from '@frithly/db';
import { PLANS, SEQ_PRESETS, coldEmailBlocked, stepKindOf, type EmailRules, type PlanKey, type SeqStep, addDays, allPass, checkEmail, mailboxCap, footer, inEuUk, nextInWindow, inWindow, sendGapMs, token, unsubscribeHeaders } from '@frithly/core';
import { sendMail, writeEmail, type MailboxRow } from '@frithly/engine';
import { countSource } from '../email';
import { adminSetting, bumpUsage, isSuppressed, log, todayIn, windowOf } from '../lib';

const APP_URL = process.env.APP_URL ?? 'http://localhost:3000';

async function defaultSequence(workspaceId: string) {
  const [s] = await db.select().from(sequences).where(and(eq(sequences.workspaceId, workspaceId), eq(sequences.isDefault, true)));
  if (s) return s;
  const [n] = await db.insert(sequences).values({ workspaceId, name: SEQ_PRESETS.mix.name, steps: SEQ_PRESETS.mix.steps, isDefault: true }).returning();
  return n;
}

/** Approved opportunities get an enrollment. They wait if no mailbox is connected yet. */
/**
 * Autopilot (Pro and Scale, when chosen): approve first emails the user would have approved anyway —
 * every check passes, the email is high confidence (medium still waits for a person), and the
 * address isn't on a do-not-contact list. Sending pace stays within each mailbox's daily cap.
 */
export async function autoApprove() {
  const wss = (await db.select().from(workspaces)).filter((w) => w.prefs?.approval === 'auto' && PLANS[w.plan as PlanKey]?.autopilot);
  for (const ws of wss) {
    const s = ws.sending;
    if (!s?.postalAddress?.trim() || !s?.optOutLine?.trim()) continue;
    const rows = await db.select({ o: opportunities, d: drafts, c: companies, ct: contacts, sig: signals })
      .from(opportunities)
      .innerJoin(drafts, and(eq(drafts.opportunityId, opportunities.id), eq(drafts.stepIndex, 0)))
      .innerJoin(companies, eq(companies.id, opportunities.companyId))
      .innerJoin(contacts, eq(contacts.id, opportunities.contactId))
      .leftJoin(signals, eq(signals.id, opportunities.signalId))
      .where(and(eq(opportunities.workspaceId, ws.id), eq(opportunities.status, 'new'), isNotNull(opportunities.releasedOn), isNull(drafts.approvedAt)))
      .limit(100);
    for (const { o, d, c, ct, sig } of rows) {
      if (!ct.email || ct.emailConfidence !== 'high' || coldEmailBlocked(c.country, c.domain)) continue;
      const checks = checkEmail({ rules: await adminSetting<EmailRules>('emailRules', {}), companyName: c.name, domain: c.domain, contactRole: ct.role, signalLabel: sig?.label, emailStatus: ct.emailStatus, emailConfidence: ct.emailConfidence, signature: s.signature, postalAddress: s.postalAddress, optOutLine: s.optOutLine, subject: d.subject, body: d.body });
      if (!allPass(checks) || await isSuppressed(ws.id, ct.email)) continue;
      await db.update(drafts).set({ approvedAt: new Date() }).where(eq(drafts.id, d.id));
      await db.update(opportunities).set({ status: 'approved', actedAt: new Date() }).where(eq(opportunities.id, o.id));
      log('send', 'autopilot approved', { workspace: ws.id, company: c.domain });
    }
  }
}

export async function enrollApproved() {
  const rows = await db
    .select({ opp: opportunities })
    .from(opportunities)
    .leftJoin(enrollments, eq(enrollments.opportunityId, opportunities.id))
    .where(and(eq(opportunities.status, 'approved'), isNull(enrollments.id)))
    .limit(200);
  for (const { opp } of rows) {
    const seq = await defaultSequence(opp.workspaceId);
    const hasMb = (await db.select({ id: mailboxes.id }).from(mailboxes).where(and(eq(mailboxes.workspaceId, opp.workspaceId), eq(mailboxes.status, 'active'))).limit(1)).length > 0;
    await db.insert(enrollments).values({
      workspaceId: opp.workspaceId, opportunityId: opp.id, sequenceId: seq.id,
      status: hasMb ? 'active' : 'waiting_mailbox', nextRunAt: new Date(), unsubToken: token(18),
    }).onConflictDoNothing();
    await db.update(opportunities).set({ status: 'sequencing' }).where(eq(opportunities.id, opp.id));
  }
  // Wake waiting enrollments once a mailbox exists.
  const waiting = await db.select({ e: enrollments }).from(enrollments).where(eq(enrollments.status, 'waiting_mailbox')).limit(500);
  for (const { e } of waiting) {
    const [mb] = await db.select({ id: mailboxes.id }).from(mailboxes).where(and(eq(mailboxes.workspaceId, e.workspaceId), eq(mailboxes.status, 'active'))).limit(1);
    if (mb) await db.update(enrollments).set({ status: 'active', nextRunAt: new Date() }).where(eq(enrollments.id, e.id));
  }
}

const RESCAN_BEFORE_FOLLOWUP_MS = 24 * 3_600_000;

/**
 * A signal found since the last email that's related to the one we wrote about (same category or same type).
 * None found: the follow-up is written as usual. Disqualifiers are never a reason to write.
 */
export async function relatedFreshSignal(companyId: string, original: typeof signals.$inferSelect | undefined, since: Date | null) {
  if (!original || !since || (!original.category && !original.subtype)) return null;
  const related = or(...[original.category ? eq(signals.category, original.category) : null, original.subtype ? eq(signals.subtype, original.subtype) : null].filter((x) => x !== null));
  const [s] = await db.select().from(signals)
    .where(and(eq(signals.companyId, companyId), ne(signals.id, original.id), gt(signals.seenAt, since), related, or(isNull(signals.category), ne(signals.category, 'DISQUALIFIER'))))
    .orderBy(desc(signals.seenAt)).limit(1);
  return s ?? null;
}

/** Pick a mailbox with room today. Sticky per enrollment so a thread stays on one sender. */
async function pickMailbox(workspaceId: string, preferred: string | null, tz: string) {
  const today = todayIn(tz);
  const list = (await db.select().from(mailboxes).where(and(eq(mailboxes.workspaceId, workspaceId), eq(mailboxes.status, 'active')))).filter((m) => !pausedProviders.includes(m.provider));
  const room = (m: typeof mailboxes.$inferSelect) => {
    const day = Math.floor((Date.now() - m.warmupStartedAt.getTime()) / 86_400_000) + 1;
    const used = m.sentDay === today ? m.sentToday : 0;
    return mailboxCap(day, m.capMax, m.dns) - used;
  };
  const ready = (m: typeof mailboxes.$inferSelect) => room(m) > 0 && (!m.nextSendAt || m.nextSendAt <= new Date());
  if (preferred) {
    const p = list.find((m) => m.id === preferred);
    if (p) return ready(p) ? p : null; // wait for the same mailbox
  }
  return list.filter(ready).sort((a, b) => room(b) - room(a))[0] ?? null;
}

/** Mailbox providers the founder paused from the admin app; their mailboxes send nothing until resumed. */
let pausedProviders: string[] = [];

export async function runDue(paused: string[] = []) {
  pausedProviders = paused;
  const due = await db
    .select()
    .from(enrollments)
    .where(and(eq(enrollments.status, 'active'), lte(enrollments.nextRunAt, new Date())))
    .orderBy(asc(enrollments.nextRunAt))
    .limit(100);
  for (const e of due) {
    try {
      await runStep(e);
    } catch (err) {
      log('send', 'step failed', { enrollment: e.id, error: (err as Error).message });
      await db.update(enrollments).set({ nextRunAt: new Date(Date.now() + 30 * 60_000) }).where(eq(enrollments.id, e.id));
    }
  }
}

async function runStep(e: typeof enrollments.$inferSelect) {
  const [ctx] = await db
    .select({ opp: opportunities, co: companies, ct: contacts, ws: workspaces, seq: sequences, sig: signals })
    .from(opportunities)
    .innerJoin(companies, eq(companies.id, opportunities.companyId))
    .innerJoin(workspaces, eq(workspaces.id, opportunities.workspaceId))
    .innerJoin(sequences, eq(sequences.id, e.sequenceId))
    .leftJoin(contacts, eq(contacts.id, opportunities.contactId))
    .leftJoin(signals, eq(signals.id, opportunities.signalId))
    .where(eq(opportunities.id, e.opportunityId));
  const stop = (reason: string, status: 'stopped' | 'done' = 'stopped') =>
    db.update(enrollments).set({ status, stoppedReason: reason, nextRunAt: null }).where(eq(enrollments.id, e.id));
  if (!ctx) return stop('missing data');
  const { opp, co, ct, ws, seq, sig } = ctx;
  if (!['trial', 'starter', 'pro', 'agency'].includes(ws.plan)) return db.update(enrollments).set({ status: 'paused', stoppedReason: 'plan inactive' }).where(eq(enrollments.id, e.id));
  if (['replied', 'meeting', 'won', 'lost'].includes(opp.status)) return stop(`opportunity ${opp.status}`);

  const step = seq.steps[e.stepIndex];
  if (!step) return stop('sequence finished', 'done');
  const advance = async (extra: Partial<typeof enrollments.$inferInsert> = {}) => {
    const next = seq.steps[e.stepIndex + 1];
    const started = extra.startedAt ?? e.startedAt ?? new Date();
    await db.update(enrollments).set({
      ...extra,
      stepIndex: e.stepIndex + 1,
      status: next ? 'active' : 'done',
      stoppedReason: next ? null : 'sequence finished',
      nextRunAt: next ? nextInWindow(addDays(started, next.day), windowOf(ws)) : null,
    }).where(eq(enrollments.id, e.id));
  };

  // LinkedIn and calls are tasks for the user (assisted mode is the default).
  if (step.channel !== 'email') {
    const title = step.channel === 'linkedin_invite' ? `Connect with ${ct?.name ?? 'contact'} on LinkedIn`
      : step.channel === 'linkedin_message' ? `Message ${ct?.name ?? 'contact'} on LinkedIn` : `Call ${ct?.name ?? 'contact'} at ${co.name}`;
    await db.insert(tasks).values({ workspaceId: ws.id, opportunityId: opp.id, enrollmentId: e.id, type: step.channel, title, note: `${step.brief}${ct?.linkedinUrl ? `\n${ct.linkedinUrl}` : ''}` });
    return advance();
  }

  if (!ct?.email) return stop('no email address');
  if (coldEmailBlocked(co.country, co.domain)) return stop('Germany or Austria: cold email needs consent');
  if (ct.emailStatus !== 'valid' && !(ct.emailStatus === 'catch_all' && process.env.ALLOW_CATCH_ALL === '1')) return stop(`email ${ct.emailStatus}`);
  if (await isSuppressed(ws.id, ct.email)) return stop('do not contact');
  const s = ws.sending;
  if (!s?.postalAddress?.trim() || !s?.optOutLine?.trim()) return db.update(enrollments).set({ status: 'paused', stoppedReason: 'add postal address and opt-out line' }).where(eq(enrollments.id, e.id));

  const win = windowOf(ws);
  if (!inWindow(new Date(), win)) {
    return db.update(enrollments).set({ nextRunAt: nextInWindow(new Date(), win) }).where(eq(enrollments.id, e.id));
  }
  const mb = await pickMailbox(ws.id, e.mailboxId, win.tz);
  if (!mb) return db.update(enrollments).set({ nextRunAt: new Date(Date.now() + 15 * 60_000) }).where(eq(enrollments.id, e.id));

  // Subject and body: step 1 is the approved draft; follow-ups are written now and must pass the checks.
  const prev = await db.select().from(messages).where(and(eq(messages.enrollmentId, e.id), eq(messages.direction, 'out'))).orderBy(asc(messages.at));
  let subject: string, body: string, freshUsed = false;
  const [d] = await db.select().from(drafts).where(and(eq(drafts.opportunityId, opp.id), eq(drafts.stepIndex, e.stepIndex)));
  if (d?.approvedAt) {
    subject = d.subject; body = d.body; freshUsed = d.fresh;
  } else if (e.stepIndex === 0) {
    return stop('first email not approved');
  } else if (d && !d.approvedAt && (ws.prefs?.approval ?? 'every') === 'every') {
    return; // waiting for the user to approve this follow-up
  } else {
    const kind = stepKindOf(seq.steps as SeqStep[], e.stepIndex);
    // Look again before following up: a fresh scan, once, then an hour for the scan queue to reach it.
    if (kind !== 'close' && co.lastScannedAt && co.lastScannedAt.getTime() !== 0 && Date.now() - co.lastScannedAt.getTime() > RESCAN_BEFORE_FOLLOWUP_MS) {
      await db.update(companies).set({ lastScannedAt: new Date(0) }).where(eq(companies.id, co.id)); // epoch = first in the scan queue
      return db.update(enrollments).set({ nextRunAt: new Date(Date.now() + 60 * 60_000) }).where(eq(enrollments.id, e.id));
    }
    const fresh = kind === 'close' ? null : await relatedFreshSignal(co.id, sig ?? undefined, prev.at(-1)?.at ?? e.startedAt ?? null);
    const [owner] = await db.select().from(users).where(eq(users.id, ws.ownerId));
    const checkBase = { rules: await adminSetting<EmailRules>('emailRules', {}), companyName: co.name, domain: co.domain, contactRole: ct.role, signalLabel: sig?.label, emailStatus: ct.emailStatus, emailConfidence: ct.emailConfidence, signature: s.signature, postalAddress: s.postalAddress, optOutLine: s.optOutLine };
    const w = await writeEmail({
      senderName: owner?.name ?? ws.name, senderCompany: ws.name, offer: ws.profile?.offer ?? '', proofPoint: ws.profile?.proofPoint ?? '',
      company: { name: co.name, domain: co.domain, industry: co.industry }, contact: { name: ct.name, role: ct.role },
      signal: { type: sig?.type ?? 'import', label: sig?.label ?? '', detail: sig?.detail },
      step: { index: e.stepIndex, brief: step.brief, sameThread: step.sameThread, kind },
      fresh: fresh ? { label: fresh.label, evidence: fresh.evidence ?? fresh.detail ?? '' } : null,
      previous: prev.map((p) => ({ subject: p.subject, body: p.body })),
    }, checkBase);
    await bumpUsage(ws.id, 'aiDrafts');
    // Follow-ups in the same thread may use a short subject; judge everything else.
    const checks = checkEmail({ ...checkBase, subject: step.sameThread ? 'same thread reply' : w.subject, body: w.body, stepKind: kind });
    if (!allPass(checks) || (ws.prefs?.approval ?? 'every') === 'every') {
      await db.insert(drafts).values({ opportunityId: opp.id, stepIndex: e.stepIndex, subject: w.subject, body: w.body, fresh: !!fresh }).onConflictDoUpdate({ target: [drafts.opportunityId, drafts.stepIndex], set: { subject: w.subject, body: w.body, fresh: !!fresh } });
      const failed = checks.filter((c) => !c.pass).map((c) => c.label);
      await db.insert(tasks).values({ workspaceId: ws.id, opportunityId: opp.id, enrollmentId: e.id, type: 'review', title: `Approve follow-up ${e.stepIndex + 1} to ${ct.name} at ${co.name}`, note: `${fresh ? `Written around something new: ${fresh.label}. ` : ''}${failed.length ? `Needs: ${failed.join('; ')}` : 'Every check passes. Approve it to send.'}` });
      return db.update(enrollments).set({ status: 'paused', stoppedReason: 'follow-up waiting for approval' }).where(eq(enrollments.id, e.id));
    }
    subject = w.subject; body = w.body; freshUsed = !!fresh;
  }

  const first = prev[0];
  const last = prev[prev.length - 1];
  const threaded = step.sameThread && first;
  const finalSubject = threaded ? (/^re:/i.test(first.subject) ? first.subject : `Re: ${first.subject}`) : subject;
  const text = `${body.trim()}\n\n${footer(s.signature, s.postalAddress, s.optOutLine, { detailsLine: inEuUk(co.country, co.domain) })}`;
  const sent = await sendMail(mb as unknown as MailboxRow, {
    to: ct.email,
    subject: finalSubject,
    text,
    inReplyTo: threaded ? last.messageId : null,
    references: threaded ? prev.map((p) => p.messageId!).filter(Boolean) : undefined,
    replyToProviderId: threaded ? last.providerId : null,
    headers: unsubscribeHeaders(APP_URL, e.unsubToken, mb.email),
  });

  const today = todayIn(win.tz);
  await db.insert(messages).values({ workspaceId: ws.id, enrollmentId: e.id, mailboxId: mb.id, direction: 'out', messageId: sent.messageId, providerId: sent.providerId, fromAddr: mb.email, toAddr: ct.email, subject: finalSubject, body: text, fresh: freshUsed });
  // Each address counts once per source, so bounce rates compare like with like.
  if (e.stepIndex === 0) await countSource(ct.source, 'sent');
  await db.update(mailboxes).set({
    sentDay: today, sentToday: mb.sentDay === today ? mb.sentToday + 1 : 1,
    nextSendAt: new Date(Date.now() + sendGapMs()), lastError: null,
    ...(sent.newSecretEnc ? { secretEnc: sent.newSecretEnc } : {}),
  }).where(eq(mailboxes.id, mb.id));
  // No new outreach to this company for 45 days after we last emailed it.
  await db.update(companies).set({ cooldownUntil: new Date(Date.now() + 45 * 86_400_000) }).where(eq(companies.id, co.id));
  await advance({ mailboxId: mb.id, threadMessageId: e.threadMessageId ?? sent.messageId, startedAt: e.startedAt ?? new Date() });
  log('send', 'sent', { to: ct.email, step: e.stepIndex });
}

