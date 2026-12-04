export type Channel = 'email' | 'linkedin_invite' | 'linkedin_message' | 'call_task';

/** What an email step is for: the first email, a same-thread nudge, a new angle, or the close-out. */
export type StepKind = 'first' | 'nudge' | 'angle' | 'close';

export interface SeqStep {
  channel: Channel;
  day: number;
  /** Brief for the AI writer. */
  brief: string;
  /** Email steps after the first reply in the same thread. */
  sameThread?: boolean;
  kind?: StepKind;
}

/*
 * Four emails on widening gaps (Day 1, 4, 11, 21): most replies come from the first email and nearly all by the third.
 * The third starts a new thread on a new angle; the fourth closes the loop. After that, switch channel or stop.
 */
const EMAILS: SeqStep[] = [
  { channel: 'email', day: 0, kind: 'first', brief: 'The signal, what it usually causes, one easy question. No pitch, no company bio, no calendar link' },
  { channel: 'email', day: 3, kind: 'nudge', sameThread: true, brief: 'Bring it back up in one line (never "did you see my last email"), name the friction more sharply, ask a sharper either/or question' },
  { channel: 'email', day: 10, kind: 'angle', brief: 'New subject, new angle: a related trade-off, what peers in their role usually run into, or a concrete example. Ask if it is worth comparing notes' },
  { channel: 'email', day: 20, kind: 'close', sameThread: true, brief: 'Close the loop with no pressure: assume it is settled for now, say they can reply here anytime if things change. No question needed, no guilt' },
];

export const SEQ_PRESETS: Record<string, { name: string; steps: SeqStep[] }> = {
  mix: {
    name: 'Email + LinkedIn (recommended)',
    steps: [
      EMAILS[0],
      { channel: 'linkedin_invite', day: 1, brief: 'Connection request, no note or a short one naming the signal' },
      EMAILS[1], EMAILS[2], EMAILS[3],
      { channel: 'linkedin_message', day: 27, brief: 'Off email now. If connected: one line on the signal and the same easy question' },
      { channel: 'call_task', day: 27, brief: 'High-value accounts only: call if a number is on file. Otherwise leave it for 60 to 90 days' },
    ],
  },
  email: {
    name: 'Email only',
    steps: EMAILS,
  },
};

export type SignalType = 'hiring' | 'funding' | 'site' | 'tech' | 'news' | 'import';

export const SIGNAL_LABELS: Record<SignalType, string> = {
  hiring: 'Hiring',
  funding: 'Funding',
  site: 'Website change',
  tech: 'Tech stack change',
  news: 'In the news',
  import: 'Imported',
};

/** Freshness-weighted score 0–100 for ranking the daily list. */
export function signalScore(type: SignalType, ageDays: number, fit: number) {
  const base: Record<SignalType, number> = { funding: 40, hiring: 35, tech: 25, site: 20, news: 20, import: 10 };
  const fresh = Math.max(0, 30 - ageDays * 2);
  return Math.min(100, Math.round(base[type] + fresh + fit * 30));
}

/** What an email step is for. Older saved sequences have no kind: work it out from position, threading and brief. */
export function stepKindOf(steps: SeqStep[], i: number): StepKind {
  const s = steps[i];
  if (!s) return 'nudge';
  if (s.kind) return s.kind;
  if (i === 0) return 'first';
  if (/close/i.test(s.brief)) return 'close';
  return s.sameThread ? 'nudge' : 'angle';
}
