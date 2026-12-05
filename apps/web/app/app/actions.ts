'use server';
import { redirect } from 'next/navigation';
import { resolveMx } from 'node:dns/promises';
import {
  and, companies, contacts, credits, db, deals, desc, drafts, enrollments, eq, inArray, invites, isNull, lookups, mailboxes, members,
  crmLinks, exclusions, gte, isNotNull, messages, opportunities, sequences, signals, sql, suppressions, tasks, users, workspaces,
  type WorkspaceIntegrations,
} from '@/lib/db';
import { LOOKUP_COST, mailHostFromMx, stepKindOf, type MailHost, CRMS, packCrmSecret, type CrmProvider, ADDONS, COLD_EMAIL_BLOCKED_REASON, PLANS, SEQ_PRESETS, coldEmailBlocked, SUBTYPES, checkEmail, encrypt, nofitSwapCap, planLimits, type ReplyClass, type SeqStep } from '@frithly/core';
import { CrmError, calcomMe, calendlyMe, checkSendingDomain, crmClient, isSlackHook, isZapierHook, sendMail, slackPost, zapierPost, testSmtpImap, writeEmail, type MailboxRow } from '@frithly/engine';
import { revalidatePath } from 'next/cache';
import { requireWorkspace, type WS } from '@/lib/auth';
import { creditsLeft, planKey, todayIn, tzOf } from '@/lib/ctx';
import { enqueue } from '@/lib/queue';
import { emailRules } from '@/lib/settings';
import { aiScope } from '@frithly/engine';
import { SLOW, allow } from '@/lib/guard';
import { saveCrm } from '@/lib/crm';
import { importCompanies, normDomain } from '@/lib/companies';
import { ADDON_PRICE, checkoutUrl, creditPackUrl, portalUrl, setItems, type CheckoutPlan } from '@/lib/billing';
import { sendSystemMail } from '@/lib/mailer';

type R = Promise<{ msg?: string; err?: string }>;
const DAY = 86_400_000;

/* ---------- helpers ---------- */
async function oppCtx(ws: WS, id: string) {
  const [r] = await db.select({ o: opportunities, c: companies, ct: contacts, s: signals })
    .from(opportunities).innerJoin(companies, eq(companies.id, opportunities.companyId))
    .leftJoin(contacts, eq(contacts.id, opportunities.contactId)).leftJoin(signals, eq(signals.id, opportunities.signalId))
    .where(and(eq(opportunities.id, id), eq(opportunities.workspaceId, ws.id)));
  return r;
}
const checkBase = async (ws: WS, r: NonNullable<Awaited<ReturnType<typeof oppCtx>>>) => ({
  rules: await emailRules(),
  companyName: r.c.name, domain: r.c.domain, contactRole: r.ct?.role ?? null, signalLabel: r.s?.label ?? null,
  emailStatus: r.ct?.emailStatus ?? 'none', signature: ws.sending?.signature, postalAddress: ws.sending?.postalAddress, optOutLine: ws.sending?.optOutLine,
});
/**
 * Reserve lookups before a lookup starts, one workspace at a time, so requests made together can never take the
 * balance below zero. The worker keeps the hold (renamed) when it finds something and removes it when it doesn't.
 */
/** Per-workspace ceilings on things that cost money each time (lookups, AI rewrites). */
const tooFast = async (ws: WS, what: 'lookup' | 'rewrite') =>
  !(await allow(`${what}:ws:${ws.id}`, what === 'lookup' ? 300 : 60, 3600, { workspaceId: ws.id }));

async function hold(ws: WS, n: number, what: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`lookups:${ws.id}`}))`);
    if ((await creditsLeft(ws, tx)).left < n) return null;
    const [h] = await tx.insert(credits).values({ workspaceId: ws.id, delta: -n, reason: `Looking up: ${what}` }).returning({ id: credits.id });
    return h!.id;
  });
}
const lowOn = (n: number) => `Low on lookups: this needs ${n}. Top up with 1,000 lookups in Billing, or wait for the monthly reset.`;
async function upsertDraft(oppId: string, step: number, subject: string, body: string, approved = false) {
  await db.insert(drafts).values({ opportunityId: oppId, stepIndex: step, subject, body, approvedAt: approved ? new Date() : null })
    .onConflictDoUpdate({ target: [drafts.opportunityId, drafts.stepIndex], set: { subject, body, ...(approved ? { approvedAt: new Date() } : {}) } });
}
async function draftFor(ws: WS, r: NonNullable<Awaited<ReturnType<typeof oppCtx>>>) {
  if (!r.ct || !ws.profile) return null;
  const [owner] = await db.select().from(users).where(eq(users.id, ws.ownerId));
  const stack = await db.select().from(signals).where(and(eq(signals.companyId, r.c.id), eq(signals.verified, true))).orderBy(desc(signals.baseWeight)).limit(6);
  const draftCtx = {
    senderName: owner?.name ?? ws.name, senderCompany: ws.name, offer: ws.profile.offer, proofPoint: ws.profile.proofPoint,
    company: { name: r.c.name, domain: r.c.domain, industry: r.c.industry }, contact: { name: r.ct.name, role: r.ct.role },
    signal: { type: r.s?.type ?? 'import', label: r.s?.label ?? '', detail: r.s?.evidence ?? r.s?.detail },
    stack: stack.filter((x) => x.category !== 'DISQUALIFIER').map((x) => ({ label: x.label, evidence: x.evidence ?? '' })),
    hypothesis: r.o.hypothesis, angle: r.o.angle,
    step: { index: 0, brief: 'Signal, what it usually causes, proof, one easy question' },
  };
  const base = await checkBase(ws, r);
  return aiScope.run({ ws: ws.id }, () => writeEmail(draftCtx, base));
}

export async function clearNotes(): R {
  const { ws } = await requireWorkspace();
  await db.update(workspaces).set({ prefs: { ...ws.prefs, notesClearedAt: new Date().toISOString() } }).where(eq(workspaces.id, ws.id));
  return {};
}

/* ---------- Today ---------- */
export async function approve(id: string, subject?: string, body?: string): R {
  const { ws } = await requireWorkspace();
  if (ws.plan === 'expired') return { err: 'Your trial has ended. Choose a plan in Billing to keep sending.' };
  const r = await oppCtx(ws, id);
  if (!r || !['new', 'saved'].includes(r.o.status)) return { err: 'This company was already handled.' };
  const [d] = await db.select().from(drafts).where(and(eq(drafts.opportunityId, id), eq(drafts.stepIndex, 0)));
  const sj = subject ?? d?.subject ?? '', bd = body ?? d?.body ?? '';
  if (!sj || !bd) return { err: 'There’s no draft yet. It’s written once we find the right person.' };
  if (coldEmailBlocked(r.c.country, r.c.domain)) return { err: `${r.c.name}: ${COLD_EMAIL_BLOCKED_REASON}` };
  const failed = checkEmail({ ...(await checkBase(ws, r)), subject: sj, body: bd }).filter((c) => !c.pass);
  if (failed.length) return { err: `${r.c.name} can’t be approved yet: ${failed[0].label.toLowerCase()}.` };
  const [hit] = await db.select().from(suppressions).where(and(inArray(suppressions.email, [r.ct!.email!.toLowerCase(), `@${r.c.domain}`])));
  if (hit && (hit.workspaceId === ws.id || hit.workspaceId === null)) return { err: `${r.c.name} is on your do-not-contact list.` };
  await upsertDraft(id, 0, sj, bd, true);
  await db.update(opportunities).set({ status: 'approved', actedAt: new Date() }).where(eq(opportunities.id, id));
  return { msg: `${r.c.name} approved. Email 1 goes out in the next sending window.` };
}

export async function approveMany(ids: string[]): R {
  let ok = 0; const bad: string[] = [];
  for (const id of ids) { const r = await approve(id); if (r.err) bad.push(r.err); else ok++; }
  return ok ? { msg: `${ok} approved. They go out in the next sending window.${bad.length ? ` ${bad.length} couldn’t be approved.` : ''}` } : { err: bad[0] ?? 'Nothing approved.' };
}

export async function skip(id: string, nofit = false): R {
  const { ws } = await requireWorkspace();
  const r = await oppCtx(ws, id);
  if (!r) return {};
  await db.update(opportunities).set({ status: nofit ? 'nofit' : 'skipped', actedAt: new Date() }).where(eq(opportunities.id, id));
  await db.update(companies).set({
    cooldownUntil: new Date(Date.now() + (nofit ? 180 : 45) * DAY),
    // "Not a fit" also stops watching it; tonight's learning run teaches the fit check from it.
    ...(nofit ? { fit: 'no', fitReasons: 'Marked not a fit by you', tier: 'cold' } : {}),
  }).where(eq(companies.id, r.c.id));
  if (nofit && r.o.releasedOn) {
    // Replace it with the next best account from the pool, up to the plan's swap allowance.
    const since = ws.plan === 'trial' ? ws.createdAt : new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const [{ n: swapped }] = await db.select({ n: sql<number>`count(*)::int` }).from(opportunities)
      .where(and(eq(opportunities.workspaceId, ws.id), eq(opportunities.status, 'nofit'), gte(opportunities.actedAt, since), isNotNull(opportunities.releasedOn)));
    if (swapped > nofitSwapCap(planKey(ws), ws.addons)) return { msg: `${r.c.name} marked not a fit. You have used this month’s replacements, so no new company was added.` };
    const [next] = await db.select({ id: opportunities.id }).from(opportunities)
      .where(and(eq(opportunities.workspaceId, ws.id), eq(opportunities.status, 'new'), isNull(opportunities.releasedOn))).orderBy(desc(opportunities.score)).limit(1);
    if (next) {
      await db.update(opportunities).set({ releasedOn: todayIn(tzOf(ws)) }).where(eq(opportunities.id, next.id));
      await enqueue('enrich-opportunity', { oppId: next.id }, next.id).catch(() => null);
    }
    return { msg: `${r.c.name} marked not a fit.${next ? ' We added another company.' : ''}` };
  }
  return { msg: `${r.c.name} skipped.` };
}

export async function restore(id: string): R {
  const { ws } = await requireWorkspace();
  const r = await oppCtx(ws, id);
  if (!r) return {};
  const [e] = await db.select().from(enrollments).where(eq(enrollments.opportunityId, id));
  if (e) {
    const sent = await db.select({ id: messages.id }).from(messages).where(eq(messages.enrollmentId, e.id)).limit(1);
    if (sent.length) return { err: 'The first email already went out, so this can’t be undone. Stop it from Outreach instead.' };
    await db.delete(enrollments).where(eq(enrollments.id, e.id));
  }
  await db.update(drafts).set({ approvedAt: null }).where(eq(drafts.opportunityId, id));
  await db.update(opportunities).set({ status: 'new', actedAt: null }).where(eq(opportunities.id, id));
  await db.update(companies).set({ cooldownUntil: null }).where(eq(companies.id, r.c.id));
  return { msg: `${r.c.name} moved back to new.` };
}

export async function saveDraft(id: string, step: number, subject: string, body: string): R {
  const { ws } = await requireWorkspace();
  if (!(await oppCtx(ws, id))) return {};
  await upsertDraft(id, step, subject, body);
  return {};
}

export async function rewriteDraft(id: string): R {
  const { ws } = await requireWorkspace();
  if (await tooFast(ws, 'rewrite')) return { err: SLOW };
  const r = await oppCtx(ws, id);
  if (!r?.ct) return { err: 'We need a contact before writing a draft.' };
  if (!process.env.ANTHROPIC_API_KEY) return { err: 'Drafting is off: no Anthropic API key is set.' };
  const w = await draftFor(ws, r);
  if (!w?.subject) return { err: 'The rewrite didn’t come back. Try again.' };
  await upsertDraft(id, 0, w.subject, w.body);
  return { msg: 'Draft rewritten.' };
}

/** Approve a follow-up that's waiting (approval mode "every email"). */
export async function approveFollowup(id: string, step: number, subject: string, body: string): R {
  const { ws } = await requireWorkspace();
  const r = await oppCtx(ws, id);
  if (!r) return {};
  const [en] = await db.select({ steps: sequences.steps }).from(enrollments).innerJoin(sequences, eq(sequences.id, enrollments.sequenceId)).where(eq(enrollments.opportunityId, id)).limit(1);
  const failed = checkEmail({ ...(await checkBase(ws, r)), subject: subject || 'same thread reply', body, stepKind: stepKindOf((en?.steps ?? []) as SeqStep[], step) }).filter((c) => !c.pass);
  if (failed.length) return { err: `Fix first: ${failed[0].label.toLowerCase()}.` };
  await upsertDraft(id, step, subject, body, true);
  await db.update(tasks).set({ doneAt: new Date() }).where(and(eq(tasks.opportunityId, id), eq(tasks.type, 'review'), isNull(tasks.doneAt)));
  await db.update(enrollments).set({ status: 'active', stoppedReason: null, nextRunAt: new Date() }).where(and(eq(enrollments.opportunityId, id), eq(enrollments.status, 'paused')));
  return { msg: `Follow-up ${step + 1} approved. It sends in the next window.` };
}

export async function useContact(oppId: string, contactId: string): R {
  const { ws } = await requireWorkspace();
  if (await tooFast(ws, 'lookup')) return { err: SLOW };
  const r = await oppCtx(ws, oppId);
  const [ct] = await db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, ws.id)));
  if (!r || !ct) return {};
  if (ct.emailStatus === 'valid') {
    await db.update(opportunities).set({ contactId: ct.id }).where(eq(opportunities.id, oppId));
    await db.delete(drafts).where(and(eq(drafts.opportunityId, oppId), eq(drafts.stepIndex, 0)));
    const r2 = await oppCtx(ws, oppId);
    const w = r2 && process.env.ANTHROPIC_API_KEY ? await draftFor(ws, r2) : null;
    if (w?.subject) await upsertDraft(oppId, 0, w.subject, w.body);
    return { msg: `Now writing to ${ct.name}.` };
  }
  const h = await hold(ws, LOOKUP_COST.email, `email for ${ct.name}`);
  if (!h) return { err: lowOn(LOOKUP_COST.email) };
  await enqueue('find-email', { contactId: ct.id, makeMain: true, hold: h }, `${ct.id}:main`).catch(() => null);
  return { msg: `Finding ${ct.name}’s email. 1 lookup if a verified email is found, nothing if not. The draft updates in a minute.` };
}

export async function findEmail(contactId: string): R {
  const { ws } = await requireWorkspace();
  if (await tooFast(ws, 'lookup')) return { err: SLOW };
  const [ct] = await db.select({ ct: contacts, c: companies.name }).from(contacts).innerJoin(companies, eq(companies.id, contacts.companyId)).where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, ws.id)));
  if (!ct) return {};
  if (ct.ct.emailStatus === 'valid') return { msg: `${ct.ct.name}’s email is already verified.` };
  const h = await hold(ws, LOOKUP_COST.email, `email for ${ct.ct.name}`);
  if (!h) return { err: lowOn(LOOKUP_COST.email) };
  await enqueue('find-email', { contactId, hold: h }, contactId).catch(() => null);
  return { msg: `Looking up ${ct.ct.name}’s email. 1 lookup if a verified email is found, nothing if not.` };
}

/** On request only: one person's phone. 10 lookups if found; free if not found, or if anyone in the workspace already revealed it. */
export async function findPhone(contactId: string): R {
  const { ws } = await requireWorkspace();
  if (await tooFast(ws, 'lookup')) return { err: SLOW };
  const [ct] = await db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, ws.id)));
  if (!ct) return {};
  if (ct.phone) return { msg: `${ct.name}’s phone is already here.` };
  if (ct.phoneCheckedAt) return { err: `We already looked: no number found for ${ct.name}. Nothing was charged.` };
  if (!ct.email && !ct.linkedinUrl) return { err: `Find ${ct.name}’s email or LinkedIn first; the phone search needs one of them.` };
  const h = await hold(ws, LOOKUP_COST.phone, `phone for ${ct.name}`);
  if (!h) return { err: lowOn(LOOKUP_COST.phone) };
  await enqueue('find-phone', { contactId, hold: h }, `${contactId}:phone`).catch(() => null);
  return { msg: `Looking for ${ct.name}’s phone. 10 lookups if one is found, nothing if not.` };
}

/* ---------- Inbox ---------- */
export async function markRead(id: string): R {
  const { ws } = await requireWorkspace();
  await db.update(messages).set({ readAt: new Date() }).where(and(eq(messages.id, id), eq(messages.workspaceId, ws.id), isNull(messages.readAt)));
  return {};
}

export async function setReplyType(id: string, cls: ReplyClass): R {
  const { ws } = await requireWorkspace();
  const [m] = await db.update(messages).set({ classification: cls }).where(and(eq(messages.id, id), eq(messages.workspaceId, ws.id))).returning();
  if (m && (cls === 'not_interested' || cls === 'optout')) {
    await db.insert(suppressions).values({ workspaceId: ws.id, email: m.fromAddr, reason: cls }).onConflictDoNothing();
    if (cls === 'optout') await db.insert(suppressions).values({ workspaceId: null, email: m.fromAddr, reason: cls }).onConflictDoNothing();
    return { msg: `${m.fromAddr} added to do-not-contact.` };
  }
  return { msg: 'Reply type updated.' };
}

export async function sendReply(msgId: string, text: string): R {
  const { ws } = await requireWorkspace();
  const [m] = await db.select().from(messages).where(and(eq(messages.id, msgId), eq(messages.workspaceId, ws.id)));
  if (!m || !text.trim()) return {};
  const [mb] = m.mailboxId ? await db.select().from(mailboxes).where(eq(mailboxes.id, m.mailboxId)) : [];
  if (!mb) return { err: 'The mailbox this reply came to isn’t connected any more.' };
  const thread = await db.select().from(messages).where(eq(messages.enrollmentId, m.enrollmentId!)).orderBy(messages.at);
  const s = ws.sending;
  const full = `${text.trim()}\n\n${s?.signature ?? ''}`.trim();
  try {
    const sent = await sendMail(mb as unknown as MailboxRow, {
      to: m.fromAddr, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, text: full,
      inReplyTo: m.messageId, references: thread.map((x) => x.messageId!).filter(Boolean), replyToProviderId: m.providerId,
    });
    await db.insert(messages).values({ workspaceId: ws.id, enrollmentId: m.enrollmentId, mailboxId: mb.id, direction: 'out', messageId: sent.messageId, providerId: sent.providerId, inReplyTo: m.messageId, fromAddr: mb.email, toAddr: m.fromAddr, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, body: full });
    if (sent.newSecretEnc) await db.update(mailboxes).set({ secretEnc: sent.newSecretEnc }).where(eq(mailboxes.id, mb.id));
  } catch (e) {
    return { err: `Couldn’t send: ${(e as Error).message}` };
  }
  return { msg: `Reply sent from ${mb.email}.` };
}

async function upsertDeal(ws: WS, oppId: string, stage: string, note?: string) {
  const r = await oppCtx(ws, oppId);
  if (!r) return null;
  const [d] = await db.insert(deals).values({ workspaceId: ws.id, companyId: r.c.id, opportunityId: oppId, stage, note })
    .onConflictDoUpdate({ target: [deals.workspaceId, deals.companyId], set: { stage, updatedAt: new Date(), ...(note ? { note } : {}) } }).returning();
  return { d, r };
}
export async function bookMeeting(oppId: string): R {
  const { ws } = await requireWorkspace();
  const x = await upsertDeal(ws, oppId, 'Meeting', 'Meeting booked');
  if (!x) return {};
  await db.update(opportunities).set({ status: 'meeting' }).where(eq(opportunities.id, oppId));
  return { msg: `${x.r.c.name} moved to Meeting in Deals.` };
}
export async function toDeal(oppId: string): R {
  const { ws } = await requireWorkspace();
  const x = await upsertDeal(ws, oppId, 'Replied', 'From inbox');
  return x ? { msg: `${x.r.c.name} added to Deals.` } : {};
}
export async function snoozeReply(oppId: string, who: string): R {
  const { ws } = await requireWorkspace();
  const r = await oppCtx(ws, oppId);
  if (!r) return {};
  const due = new Date(Date.now() + 30 * DAY);
  await db.insert(tasks).values({ workspaceId: ws.id, opportunityId: oppId, type: 'custom', title: `Check back with ${who} at ${r.c.name}`, dueAt: due });
  return { msg: `Task added for ${due.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}.` };
}

/* ---------- Deals ---------- */
export async function moveDeal(id: string, stage: string, value?: number): R {
  const { ws } = await requireWorkspace();
  // Won needs a deal size, so Analytics can show what outbound brought in.
  if (stage === 'Won') {
    const [cur] = await db.select({ v: deals.valueUsd }).from(deals).where(and(eq(deals.id, id), eq(deals.workspaceId, ws.id)));
    const v = value !== undefined ? Math.round(value) : cur?.v ?? 0;
    if (!Number.isFinite(v) || v <= 0) return { err: 'Add the deal size to mark it won.' };
    value = Math.min(v, 2_000_000_000);
  }
  const [d] = await db.update(deals).set({ stage, updatedAt: new Date(), ...(stage === 'Won' ? { valueUsd: value } : {}) }).where(and(eq(deals.id, id), eq(deals.workspaceId, ws.id))).returning();
  if (d?.opportunityId) {
    const st = stage === 'Won' ? 'won' : stage === 'Lost' ? 'lost' : stage === 'Meeting' || stage === 'Proposal' ? 'meeting' : 'replied';
    await db.update(opportunities).set({ status: st }).where(eq(opportunities.id, d.opportunityId));
  }
  return { msg: `Moved to ${stage}.` };
}
export async function newDeal(companyId: string, value: number, stage: string): R {
  const { ws } = await requireWorkspace();
  const [c] = await db.select().from(companies).where(and(eq(companies.id, companyId), eq(companies.workspaceId, ws.id)));
  if (!c) return {};
  const [o] = await db.select().from(opportunities).where(and(eq(opportunities.workspaceId, ws.id), eq(opportunities.companyId, c.id)));
  await db.insert(deals).values({ workspaceId: ws.id, companyId: c.id, opportunityId: o?.id, stage, valueUsd: Math.max(0, Math.round(value) || 0), note: 'Added by you' })
    .onConflictDoUpdate({ target: [deals.workspaceId, deals.companyId], set: { stage, valueUsd: Math.max(0, Math.round(value) || 0), updatedAt: new Date() } });
  return { msg: 'Deal added.' };
}
export async function updateDeal(id: string, value: number, note: string): R {
  const { ws } = await requireWorkspace();
  await db.update(deals).set({ valueUsd: Math.max(0, Math.round(value) || 0), note, updatedAt: new Date() }).where(and(eq(deals.id, id), eq(deals.workspaceId, ws.id)));
  return { msg: 'Deal updated.' };
}

/* ---------- Tasks ---------- */
export async function addTask(title: string, companyId: string, dueDays: number): R {
  const { ws } = await requireWorkspace();
  if (!title.trim()) return {};
  let opp: string | undefined;
  if (companyId) { const [o] = await db.select().from(opportunities).where(and(eq(opportunities.workspaceId, ws.id), eq(opportunities.companyId, companyId))); opp = o?.id; }
  await db.insert(tasks).values({ workspaceId: ws.id, opportunityId: opp, type: 'custom', title: title.trim(), dueAt: new Date(Date.now() + dueDays * DAY) });
  return { msg: 'Task added.' };
}
export async function setTaskDone(id: string, done: boolean): R {
  const { ws } = await requireWorkspace();
  const [t] = await db.update(tasks).set({ doneAt: done ? new Date() : null }).where(and(eq(tasks.id, id), eq(tasks.workspaceId, ws.id))).returning();
  return t && done ? { msg: 'Task done.' } : {};
}
export async function deleteTask(id: string): R {
  const { ws } = await requireWorkspace();
  await db.delete(tasks).where(and(eq(tasks.id, id), eq(tasks.workspaceId, ws.id)));
  return { msg: 'Task deleted.' };
}

/* ---------- Find & enrich ---------- */
export async function lookupCompany(raw: string): R {
  const { ws } = await requireWorkspace();
  if (await tooFast(ws, 'lookup')) return { err: SLOW };
  const domain = normDomain(raw);
  if (!domain) return { err: 'That doesn’t look like a company website.' };
  const h = await hold(ws, LOOKUP_COST.email, domain);
  if (!h) return { err: lowOn(LOOKUP_COST.email) };
  await importCompanies(ws.id, domain, 'manual');
  const [c] = await db.select().from(companies).where(and(eq(companies.workspaceId, ws.id), eq(companies.domain, domain)));
  await db.insert(lookups).values({ workspaceId: ws.id, companyId: c.id });
  await enqueue('lookup-company', { companyId: c.id, hold: h }, `${c.id}:lookup`).catch(() => null);
  return { msg: `Looking up ${domain}. 1 lookup if we find a verified email, nothing if not. It shows here in a minute or two.` };
}
export async function bulkLookup(list: string[]): R {
  const { ws } = await requireWorkspace();
  if (await tooFast(ws, 'lookup')) return { err: SLOW };
  const ds = [...new Set(list.map(normDomain).filter(Boolean) as string[])];
  const { left } = await creditsLeft(ws);
  if (left < ds.length * LOOKUP_COST.email) return { err: lowOn(ds.length * LOOKUP_COST.email) };
  let started = 0;
  for (const d of ds) { if ((await lookupCompany(d)).err) break; started++; }
  return { msg: `Looking up ${started} ${started === 1 ? 'company' : 'companies'}. 1 lookup for each verified email found, nothing for the rest.` };
}
export async function addToWatchlist(text: string): R {
  const { ws } = await requireWorkspace();
  const r = await importCompanies(ws.id, text);
  const fresh = await db.select({ id: companies.id }).from(companies).where(and(eq(companies.workspaceId, ws.id), isNull(companies.lastScannedAt)));
  for (const c of fresh) await enqueue('scan-company', { companyId: c.id }, c.id).catch(() => null);
  return { msg: `${r.added} companies added to your watchlist. We check them every day.` };
}

/* ---------- Outreach ---------- */
export async function saveSequence(steps: SeqStep[]): R {
  const { ws } = await requireWorkspace();
  const sorted = steps.slice(0, 9).map((s, i) => ({ channel: s.channel, day: i === 0 ? 0 : Math.max(1, Math.min(60, Math.round(s.day))), brief: s.brief || 'Follow-up' }))
    .sort((a, b) => a.day - b.day);
  if (sorted[0]?.channel !== 'email') return { err: 'The first step has to be an email.' };
  // Each email's job comes from its place: 2nd nudges in the thread, 3rd opens a new thread on a new angle, the last closes the loop.
  const emails = sorted.filter((s) => s.channel === 'email').length;
  let n = 0;
  const clean: SeqStep[] = sorted.map((s) => {
    if (s.channel !== 'email') return s;
    const i = n++;
    const kind = i === 0 ? 'first' : i === emails - 1 && emails >= 3 ? 'close' : i === 2 ? 'angle' : 'nudge';
    return { ...s, kind, ...(kind === 'nudge' || kind === 'close' ? { sameThread: true } : {}) };
  });
  const [seq] = await db.select().from(sequences).where(and(eq(sequences.workspaceId, ws.id), eq(sequences.isDefault, true)));
  if (seq) await db.update(sequences).set({ steps: clean }).where(eq(sequences.id, seq.id));
  else await db.insert(sequences).values({ workspaceId: ws.id, name: 'Default', steps: clean, isDefault: true });
  return { msg: 'Sequence saved. New companies use it; running ones keep theirs.' };
}
export async function presetSequence(key: string): R {
  const p = SEQ_PRESETS[key];
  return p ? saveSequence(p.steps) : {};
}
export async function setApproval(mode: 'every' | 'first' | 'auto'): R {
  const { ws } = await requireWorkspace();
  if (mode === 'auto' && !PLANS[planKey(ws)].autopilot) return { err: 'Autopilot is on Pro and Scale. Upgrade in Billing to turn it on.' };
  await db.update(workspaces).set({ prefs: { ...ws.prefs, approval: mode } }).where(eq(workspaces.id, ws.id));
  return { msg: mode === 'every' ? 'You’ll approve every email, follow-ups included.' : mode === 'first' ? 'You’ll approve first emails; follow-ups send on their own.' : 'Autopilot is on. Emails that pass every check send within your daily limits; anything unsure waits for you.' };
}
/** The email provider for an address, from its domain's MX records. Public DNS, safe to show. */
async function lookupMailHost(email: string): Promise<MailHost | null> {
  const domain = email.trim().toLowerCase().split('@')[1];
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  if (domain === 'gmail.com' || domain === 'googlemail.com') return { ...mailHostFromMx(['gmail-smtp-in.l.google.com'])!, name: 'Gmail' };
  if (/^(outlook|hotmail|live)\./.test(domain)) return mailHostFromMx(['x.outlook.com']);
  const mx = await Promise.race([resolveMx(domain).then((r) => r.map((x) => x.exchange)), new Promise<string[]>((ok) => setTimeout(() => ok([]), 4000))]).catch(() => []);
  return mailHostFromMx(mx);
}
export async function detectMailHost(email: string): Promise<{ host: MailHost | null }> {
  await requireWorkspace();
  return { host: await lookupMailHost(email) };
}
export async function addMailbox(f: { email: string; fromName: string; password: string; custom: boolean; smtpHost?: string; smtpPort?: string; imapHost?: string; user?: string; existing: boolean }): R {
  const { ws } = await requireWorkspace();
  const lim = planLimits(planKey(ws), ws.addons);
  const n = (await db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.workspaceId, ws.id))).length;
  if (n >= lim.mailboxes) return { err: `Your plan includes ${lim.mailboxes} mailbox${lim.mailboxes > 1 ? 'es' : ''}. Add one in Billing.` };
  const email = f.email.trim().toLowerCase();
  const port = Number(f.smtpPort || 465);
  // Detected again here rather than trusted from the browser: it decides where the password is sent.
  const host = f.custom ? null : await lookupMailHost(email);
  if (host?.signIn === 'microsoft') return { err: 'This is a Microsoft 365 mailbox. Use “Continue with Microsoft” instead of a password.' };
  if (!host && (!f.smtpHost?.trim() || !f.imapHost?.trim())) return { err: 'We couldn’t tell your email provider. Enter the SMTP and IMAP server names.' };
  const cfg = host
    ? { smtpHost: host.smtpHost, smtpPort: host.smtpPort, smtpSecure: host.smtpPort === 465, imapHost: host.imapHost, imapPort: host.imapPort, imapSecure: true }
    : { smtpHost: f.smtpHost!.trim(), smtpPort: port, smtpSecure: port === 465, imapHost: f.imapHost!.trim(), imapPort: 993, imapSecure: true };
  const password = host?.stripSpaces ? f.password.replace(/\s+/g, '') : f.password;
  const config = { ...cfg, user: f.user || email };
  try { await testSmtpImap(config, password); } catch (e) {
    const msg = (e as Error).message;
    // Google's answer to a normal password is cryptic; say what to do.
    if (host?.key === 'google' && /Username and Password not accepted|Application-specific password required|535|534/i.test(msg)) return { err: 'Google needs an app password here, not your normal password. Follow the steps above, or use “Continue with Google”.' };
    return { err: msg };
  }
  // An inbox you already send from is warm: start it at full volume. A new domain ramps up over 3 weeks.
  const warm = f.existing ? new Date(Date.now() - 21 * DAY) : new Date();
  await db.insert(mailboxes).values({ workspaceId: ws.id, email, fromName: f.fromName || null, provider: 'smtp', config, secretEnc: encrypt(password), warmupStartedAt: warm })
    .onConflictDoUpdate({ target: [mailboxes.workspaceId, mailboxes.email], set: { config, secretEnc: encrypt(password), status: 'active', lastError: null } });
  return { msg: f.existing ? 'Mailbox connected. Ready to send today.' : 'Mailbox connected. Warm-up starts today.' };
}
export async function mailboxAct(id: string, act: 'pause' | 'resume' | 'remove'): R {
  const { ws } = await requireWorkspace();
  const w = and(eq(mailboxes.id, id), eq(mailboxes.workspaceId, ws.id));
  if (act === 'remove') await db.delete(mailboxes).where(w);
  else await db.update(mailboxes).set({ status: act === 'pause' ? 'paused' : 'active', ...(act === 'resume' ? { lastError: null } : {}) }).where(w);
  return { msg: act === 'remove' ? 'Mailbox removed.' : act === 'pause' ? 'Mailbox paused.' : 'Mailbox resumed.' };
}

/** Analytics: weigh a buying reason more (boost), stop watching it (mute), or undo either. */
export async function tuneReason(subtype: string, act: 'boost' | 'mute' | 'reset'): R {
  const { ws } = await requireWorkspace();
  if (!(subtype in SUBTYPES)) return { err: 'Unknown reason.' };
  const label = SUBTYPES[subtype as keyof typeof SUBTYPES].label;
  const boosted = new Set(ws.prefs?.boosted ?? []), unwatched = new Set(ws.prefs?.unwatched ?? []);
  boosted.delete(subtype); unwatched.delete(subtype);
  if (act === 'boost') boosted.add(subtype);
  if (act === 'mute') unwatched.add(subtype);
  await db.update(workspaces).set({ prefs: { ...ws.prefs, boosted: [...boosted], unwatched: [...unwatched] } }).where(eq(workspaces.id, ws.id));
  revalidatePath('/app/analytics');
  return { msg: act === 'boost' ? `${label} now counts for more from the next scan.` : act === 'mute' ? `${label} is switched off. Turn it back on here or in Settings.` : `${label} is back to normal.` };
}

/** "Check again" in Domain setup: re-read one mailbox's DNS now. */
export async function checkDomain(id: string): R {
  const { ws } = await requireWorkspace();
  const [mb] = await db.select().from(mailboxes).where(and(eq(mailboxes.id, id), eq(mailboxes.workspaceId, ws.id)));
  if (!mb) return { err: 'Mailbox not found.' };
  const dns = await checkSendingDomain(mb.email);
  if (!dns) return { err: 'Couldn’t read your DNS just now. Nothing changed; try again in a minute.' };
  await db.update(mailboxes).set({ dns }).where(eq(mailboxes.id, mb.id));
  revalidatePath('/app/outreach');
  const todo = dns.items.filter((i) => !i.ok).length;
  return { msg: todo ? `${todo} of 3 records still need a change.` : 'All three records are set up.' };
}

/* ---------- Settings ---------- */
const list = (v: FormDataEntryValue | null) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
export async function saveProfile(fd: FormData): R {
  const { ws } = await requireWorkspace();
  const p = ws.profile ?? { offer: '', proofPoint: '', industries: [], sizes: [], countries: [], keywords: [], titles: [], hiringRoles: [] };
  const sender = String(fd.get('sender') ?? '').trim();
  await db.update(workspaces).set({
    name: String(fd.get('name') ?? ws.name).trim() || ws.name,
    website: normDomain(String(fd.get('site') ?? '')) ?? ws.website,
    profile: { ...p, offer: String(fd.get('sells') ?? '').trim(), proofPoint: String(fd.get('proof') ?? '').trim(), industries: list(fd.get('industries')), countries: list(fd.get('countries')), sizes: list(fd.get('sizes')), titles: list(fd.get('titles')) },
    sending: {
      ...(ws.sending ?? { tz: 'UTC', days: [1, 2, 3, 4, 5], startHour: 8, endHour: 17, signature: '', postalAddress: '', optOutLine: '' }),
      signature: String(fd.get('signature') ?? '').trim() || `${sender}\n${ws.name}`,
      postalAddress: String(fd.get('address') ?? '').trim(), optOutLine: String(fd.get('optout') ?? '').trim(),
      tz: String(fd.get('tz') ?? ws.sending?.tz ?? 'UTC'),
      days: fd.getAll('days').map(Number).filter((d) => d >= 1 && d <= 7).length ? fd.getAll('days').map(Number) : [1, 2, 3, 4, 5],
      startHour: Number(fd.get('start') ?? 8), endHour: Number(fd.get('end') ?? 17),
    },
  }).where(eq(workspaces.id, ws.id));
  return { msg: 'Profile saved. New drafts use it.' };
}
export async function saveSignals(fd: FormData): R {
  const { ws } = await requireWorkspace();
  if (!ws.profile) return {};
  const n = (k: string, lo: number, hi: number, d: number) => { const v = Number(fd.get(k)); return Number.isFinite(v) && v >= lo && v <= hi ? v : d; };
  const watched = new Set(fd.getAll('watch').map(String));
  const unwatched = Object.keys(SUBTYPES).filter((k) => SUBTYPES[k as keyof typeof SUBTYPES].category !== 'DISQUALIFIER' && !watched.has(k));
  await db.update(workspaces).set({
    profile: {
      ...ws.profile, competitors: list(fd.get('competitors')), hiringRoles: list(fd.get('hiring')),
      gate: { minScore: n('minScore', 20, 200, 60), minCategories: n('minCategories', 1, 4, 2), strongSingle: n('strongSingle', 20, 45, 35), allowCombos: fd.get('allowCombos') === 'on', allowSingle: fd.get('allowSingle') === 'on' },
    },
    prefs: { ...ws.prefs, unwatched },
  }).where(eq(workspaces.id, ws.id));
  return { msg: 'Signal settings saved. They apply from the next scan.' };
}
export async function addDnc(v: string): R {
  const { ws } = await requireWorkspace();
  const added: string[] = [];
  for (const raw of v.split(/[\s,;]+/)) {
    const x = raw.trim().toLowerCase();
    if (!x) continue;
    const email = x.includes('@') ? x : `@${x.replace(/^@/, '')}`;
    await db.insert(suppressions).values({ workspaceId: ws.id, email, reason: 'manual' }).onConflictDoNothing();
    added.push(email.startsWith('@') ? x : email);
  }
  return added.length ? { msg: `${added.join(', ')} will never be contacted.` } : {};
}
export async function removeDnc(id: string): R {
  const { ws } = await requireWorkspace();
  await db.delete(suppressions).where(and(eq(suppressions.id, id), eq(suppressions.workspaceId, ws.id)));
  return { msg: 'Removed from do-not-contact.' };
}
export async function invite(email: string): R {
  const { user, ws } = await requireWorkspace();
  const e = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return { err: 'Enter a valid email.' };
  const lim = planLimits(planKey(ws), ws.addons);
  const used = (await db.select({ u: members.userId }).from(members).where(eq(members.workspaceId, ws.id))).length + (await db.select({ id: invites.id }).from(invites).where(and(eq(invites.workspaceId, ws.id), isNull(invites.acceptedAt)))).length;
  if (used >= lim.seats) return { err: `All ${lim.seats} seats are in use. Add a seat in Billing.` };
  await db.insert(invites).values({ workspaceId: ws.id, email: e }).onConflictDoNothing();
  await sendSystemMail(e, `${user.name ?? user.email} invited you to ${ws.name} on Frithly`, `Join ${ws.name} on Frithly: ${process.env.APP_URL}/login?email=${encodeURIComponent(e)}\n\nSign in with this email address and you'll land in the workspace.`);
  return { msg: `Invite sent to ${e}.` };
}
export async function removeMember(userId: string): R {
  const { user, ws } = await requireWorkspace();
  if (userId === ws.ownerId || userId === user.id) return { err: 'The owner can’t be removed.' };
  await db.delete(members).where(and(eq(members.workspaceId, ws.id), eq(members.userId, userId)));
  return { msg: 'Removed from the workspace.' };
}
export async function cancelInvite(id: string): R {
  const { ws } = await requireWorkspace();
  await db.delete(invites).where(and(eq(invites.id, id), eq(invites.workspaceId, ws.id)));
  return { msg: 'Invite cancelled.' };
}
export async function restartOnboarding(): Promise<void> {
  const { ws } = await requireWorkspace();
  await db.update(workspaces).set({ onboardedAt: null }).where(eq(workspaces.id, ws.id));
  redirect('/onboarding');
}

/* ---------- Billing ---------- */
export async function checkout(plan: CheckoutPlan): Promise<void> {
  const { user, ws } = await requireWorkspace();
  redirect(await checkoutUrl(ws, user.email, plan));
}
export async function buyCredits(): Promise<void> {
  const { user, ws } = await requireWorkspace();
  if (ws.plan === 'trial' || ws.plan === 'expired') redirect('/app/billing');
  redirect(await creditPackUrl(ws, user.email));
}
export async function billingPortal(): Promise<void> {
  const { ws } = await requireWorkspace();
  if (!ws.billingCustomerId) redirect('/app/billing');
  redirect(await portalUrl(ws));
}
/** Add or remove one unit of an add-on on their subscription (charged pro rata now). */
async function changeAddon(key: keyof typeof ADDON_PRICE, by: 1 | -1): R {
  const { ws } = await requireWorkspace();
  const price = ADDON_PRICE[key]?.();
  if (!ws.billingSubscriptionId) return by > 0 ? { err: 'Choose a plan first.' } : {};
  if (!price) return by > 0 ? { err: 'This add-on isn’t set up yet.' } : {};
  const have = (ws.addons[key] ?? 0) - (ws.bonus[key] ?? 0);
  if (by > 0 && have >= ADDONS[key].max) return { err: 'That add-on is at its maximum.' };
  await setItems(ws.billingSubscriptionId, (items) => {
    const it = items.find((i) => i.price_id === price);
    if (!it) return by > 0 ? [...items, { price_id: price, quantity: 1 }] : items;
    it.quantity += by;
    return items.filter((i) => i.quantity > 0);
  });
  return { msg: by > 0 ? `${ADDONS[key].name} added.` : `${ADDONS[key].name} removed.` };
}
export async function addAddon(key: keyof typeof ADDON_PRICE): R {
  // shortcut: LinkedIn automation isn't built yet, so it can't be bought; remove when it ships.
  if (key === 'linkedinAuto') return { err: 'This add-on isn’t available yet.' };
  return changeAddon(key, 1);
}
export async function removeAddon(key: keyof typeof ADDON_PRICE): R {
  return changeAddon(key, -1);
}


/* ---------- Finding companies: daily number, triggers, skip list ---------- */

export async function saveFinding(fd: FormData): R {
  const { ws } = await requireWorkspace();
  if (!ws.profile) return {};
  const perDay = Math.max(0, Math.min(500, Math.round(Number(fd.get('perDay')) || 0)));
  const on = new Set(fd.getAll('trigger').map(String));
  const triggers = (ws.profile.triggers ?? []).map((t) => ({ ...t, enabled: on.has(t.id) }));
  await db.update(workspaces).set({ profile: { ...ws.profile, triggers }, prefs: { ...ws.prefs, discoveryPerDay: perDay } }).where(eq(workspaces.id, ws.id));
  return { msg: perDay ? `Saved. Frithly checks up to ${perDay} new companies a day.` : 'Saved. Finding new companies is paused.' };
}

/** Ask for fresh trigger suggestions now (choices you switched off stay off) and run discovery. */
export async function refreshTriggers(): R {
  const { ws } = await requireWorkspace();
  if (!ws.profile) return {};
  await db.update(workspaces).set({ profile: { ...ws.profile, triggersAt: undefined } }).where(eq(workspaces.id, ws.id));
  await enqueue('discover-workspace', { wsId: ws.id }, `${ws.id}:${Date.now()}`).catch(() => null);
  return { msg: 'New trigger suggestions are on the way. Refresh this page in a minute.' };
}

/** Domains (one per line, or CSV with the domain first) that Frithly must never add or watch. */
export async function addExclusions(text: string, reason: string): R {
  const { ws } = await requireWorkspace();
  const why = ['customer', 'deal', 'competitor', 'dnc', 'excluded'].includes(reason) ? reason : 'excluded';
  const domains = [...new Set(text.split(/[\r\n,;\s]+/).map((d) => normDomain(d)).filter((d): d is string => !!d))];
  if (!domains.length) return { err: 'No domains found. Paste one domain per line, like acme.com.' };
  for (const d of domains) await db.insert(exclusions).values({ workspaceId: ws.id, domain: d, reason: why }).onConflictDoNothing();
  // Already being watched: stop.
  await db.update(companies).set({ fit: 'no', fitReasons: 'On your skip list', tier: 'cold' }).where(and(eq(companies.workspaceId, ws.id), inArray(companies.domain, domains)));
  return { msg: `${domains.length} ${domains.length === 1 ? 'company' : 'companies'} added to your skip list.` };
}

export async function removeExclusion(id: string): R {
  const { ws } = await requireWorkspace();
  await db.delete(exclusions).where(and(eq(exclusions.id, id), eq(exclusions.workspaceId, ws.id)));
  return { msg: 'Removed from your skip list.' };
}

/* ---------- CRM (one-way: Frithly → HubSpot or Pipedrive) ---------- */

/** Check what the user pasted against the CRM before saving it; store it encrypted. */
export async function connectCrm(provider: CrmProvider, raw: Record<string, string>): R {
  const { ws } = await requireWorkspace();
  const info = CRMS[provider];
  if (!info || info.kind !== 'token') return { err: 'Unknown CRM.' };
  if (ws.crm && ws.crm.provider !== provider) return { err: `Disconnect ${CRMS[ws.crm.provider as CrmProvider]?.name ?? 'your current CRM'} first. Frithly syncs to one CRM at a time.` };
  const fields: Record<string, string> = {};
  for (const f of info.fields) {
    const v = (raw[f.key] ?? '').trim();
    if (!v || v.length > 500 || (f.secret && (v.length < 10 || /\s/.test(v)))) return { err: `Check the ${f.label.toLowerCase()} and paste it again.` };
    fields[f.key] = v;
  }
  const secret = packCrmSecret(fields);
  let account: string;
  try {
    account = await crmClient(provider, secret).verify();
  } catch (e) {
    const auth = e instanceof CrmError && e.auth;
    return { err: auth ? `${info.name} refused that key. Check it was copied in full and has the permissions listed.` : `We couldn’t reach ${info.name} just now. Check the details and try again in a minute.` };
  }
  await saveCrm(ws, provider, secret, account);
  revalidatePath('/app/integrations');
  return { msg: `Connected to ${account}. Companies that reply start appearing there within a few minutes.` };
}

/** Stop syncing and forget the token. What's already in the CRM stays there. */
export async function disconnectCrm(): R {
  const { ws } = await requireWorkspace();
  await db.update(workspaces).set({ crm: null }).where(eq(workspaces.id, ws.id));
  await db.delete(crmLinks).where(eq(crmLinks.workspaceId, ws.id));
  revalidatePath('/app/integrations');
  return { msg: 'Disconnected. Nothing was removed from your CRM.' };
}

/* ---------- Slack, Zapier, Calendly, booking link ---------- */

type Svc = 'slack' | 'zapier' | 'calendly' | 'calcom' | 'google' | 'microsoft';
async function setIntegrations(ws: WS, next: WorkspaceIntegrations) {
  await db.update(workspaces).set({ integrations: next }).where(eq(workspaces.id, ws.id));
  revalidatePath('/app/integrations');
}

/** Paste a Slack or Zapier link. We send a test so the user sees it work (and Zapier learns the fields). */
export async function saveHook(svc: 'slack' | 'zapier', raw: string): R {
  const { ws } = await requireWorkspace();
  const url = raw.trim();
  if (svc === 'slack' && !isSlackHook(url)) return { err: 'Paste the Slack webhook link. It starts with https://hooks.slack.com/services/' };
  if (svc === 'zapier' && !isZapierHook(url)) return { err: 'Paste the Zapier webhook link. It starts with https://hooks.zapier.com/hooks/catch/' };
  try {
    if (svc === 'slack') await slackPost(url, `Frithly is connected. Replies with interest, booked meetings and wins from ${ws.name} will show up here.`);
    else await zapierPost(url, { event: 'test', at: new Date().toISOString(), link: `${process.env.APP_URL}/app/inbox`, company: { name: 'Example Ltd', domain: 'example.com' }, person: { name: 'Sam Example', email: 'sam@example.com', title: 'Head of Sales' }, reply: { type: 'interested', text: 'Example reply text', at: new Date().toISOString() } });
  } catch {
    return { err: `${svc === 'slack' ? 'Slack' : 'Zapier'} didn’t accept that link. Copy it again and check it isn’t turned off.` };
  }
  // Start from now: what already happened isn't posted.
  await db.execute(sql`insert into event_log (workspace_id, key) select ${ws.id}, ${`hook:${svc}:`} || id || ':' || status from opportunities where workspace_id = ${ws.id} and status in ('replied','meeting','won','lost') on conflict do nothing`);
  await setIntegrations(ws, { ...ws.integrations, [svc]: { enc: encrypt(url), addedAt: new Date().toISOString() } });
  return { msg: svc === 'slack' ? 'Connected. We sent a test message to your channel.' : 'Connected. We sent a test event; use it to set up your Zap.' };
}

export async function connectCalendly(raw: string): R {
  const { ws } = await requireWorkspace();
  const token = raw.trim();
  if (token.length < 20 || /\s/.test(token)) return { err: 'Paste the whole personal access token from Calendly.' };
  let me;
  try { me = await calendlyMe(token); } catch (e) {
    return { err: e instanceof CrmError && e.auth ? 'Calendly refused that token. Create a new one and paste it in full.' : 'We couldn’t reach Calendly just now. Try again in a minute.' };
  }
  const i = ws.integrations ?? {};
  await setIntegrations(ws, { ...i, calendly: { enc: encrypt(token), user: me.uri, account: me.email, addedAt: new Date().toISOString() }, bookingLink: i.bookingLink ?? me.scheduling_url });
  return { msg: `Connected to ${me.email}. Meetings booked with your contacts will move them to Meeting.` };
}

export async function removeIntegration(svc: Svc): R {
  const { ws } = await requireWorkspace();
  const next = { ...ws.integrations };
  delete next[svc];
  await setIntegrations(ws, next);
  return { msg: 'Disconnected.' };
}

export async function connectCalcom(raw: string): R {
  const { ws } = await requireWorkspace();
  const key = raw.trim();
  if (!/^cal_(live|test)_\S{8,}$/.test(key)) return { err: 'Paste the whole API key from Cal.com. It starts with cal_live_.' };
  let me;
  try { me = await calcomMe(key); } catch (e) {
    return { err: e instanceof CrmError && e.auth ? 'Cal.com refused that key. Create a new one and paste it in full.' : 'We couldn’t reach Cal.com just now. Try again in a minute.' };
  }
  const i = ws.integrations ?? {};
  // Look back a week on the first check, so bookings already made are found too.
  await setIntegrations(ws, { ...i, calcom: { enc: encrypt(key), account: me.email, addedAt: new Date().toISOString(), checkedAt: new Date(Date.now() - 7 * 864e5).toISOString() }, bookingLink: i.bookingLink ?? (me.username ? `https://cal.com/${me.username}` : undefined) });
  return { msg: `Connected to ${me.email}. Bookings by your contacts will show in Calendar.` };
}

export async function saveBookingLink(raw: string): R {
  const { ws } = await requireWorkspace();
  const link = raw.trim();
  if (link && (!/^https:\/\/[^\s<>"]+$/.test(link) || link.length > 300)) return { err: 'Use a full https:// link to your booking page.' };
  await setIntegrations(ws, { ...ws.integrations, bookingLink: link || undefined });
  return { msg: link ? 'Booking link saved. Add it to any reply from the inbox.' : 'Booking link removed.' };
}
