/** Footer, unsubscribe headers and reply classification helpers. */

/** EU and EEA countries plus the UK, by name and code. */
const EU_UK_NAMES = ['austria', 'belgium', 'bulgaria', 'croatia', 'cyprus', 'czechia', 'czech republic', 'denmark', 'estonia', 'finland', 'france', 'germany', 'greece', 'hungary', 'ireland', 'italy', 'latvia', 'lithuania', 'luxembourg', 'malta', 'netherlands', 'the netherlands', 'poland', 'portugal', 'romania', 'slovakia', 'slovenia', 'spain', 'sweden', 'iceland', 'liechtenstein', 'norway', 'united kingdom', 'uk', 'great britain', 'england', 'scotland', 'wales', 'northern ireland', 'europe', 'eu'];
const EU_UK_CODES = ['at', 'be', 'bg', 'hr', 'cy', 'cz', 'dk', 'ee', 'fi', 'fr', 'de', 'gr', 'hu', 'ie', 'it', 'lv', 'lt', 'lu', 'mt', 'nl', 'pl', 'pt', 'ro', 'sk', 'si', 'es', 'se', 'is', 'li', 'no', 'gb', 'uk', 'eu'];

/** Is this company in the EU, EEA or UK? By its recorded country, else by its domain ending (.de, .co.uk). */
export function inEuUk(country?: string | null, domain?: string | null): boolean {
  const c = (country ?? '').trim().toLowerCase();
  if (c) return EU_UK_NAMES.includes(c) || EU_UK_CODES.includes(c);
  const tld = (domain ?? '').toLowerCase().split('.').pop() ?? '';
  return EU_UK_CODES.includes(tld);
}

/** Germany and Austria require prior consent for cold B2B email (UWG §7, TKG 2021), so Frithly never cold-emails them. */
export function coldEmailBlocked(country?: string | null, domain?: string | null): boolean {
  const c = (country ?? '').trim().toLowerCase();
  if (c) return ['germany', 'deutschland', 'de', 'austria', 'österreich', 'oesterreich', 'at'].includes(c);
  return /\.(de|at)$/.test((domain ?? '').toLowerCase());
}
export const COLD_EMAIL_BLOCKED_REASON = 'Cold email to companies in Germany and Austria needs their prior consent, so Frithly doesn’t send it. Reach them on LinkedIn or by phone instead.';

/** Added to the opt-out line for EU and UK recipients: says, without a link, that the source is available on request. */
export const DETAILS_LINE = 'Happy to say where I found your details if you ask.';

export function footer(signature: string, postalAddress: string, optOutLine: string, opts: { detailsLine?: boolean } = {}) {
  let opt = optOutLine.trim();
  if (opts.detailsLine && !/where i (found|got)/i.test(opt)) opt = `${opt} ${DETAILS_LINE}`.trim();
  return `${signature.trim()}\n\n${opt}\n${postalAddress.trim()}`.trim();
}

export function unsubscribeHeaders(appUrl: string, unsubToken: string, mailto: string) {
  const url = `${appUrl.replace(/\/$/, '')}/u/${unsubToken}/one-click`;
  return {
    'List-Unsubscribe': `<${url}>, <mailto:${mailto}?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

export type ReplyClass = 'interested' | 'meeting' | 'later' | 'not_interested' | 'optout' | 'out_of_office' | 'bounce' | 'referral' | 'other';

export const REPLY_LABEL: Record<ReplyClass, string> = {
  interested: 'Interested', meeting: 'Wants a meeting', later: 'Not now', not_interested: 'Not interested', optout: 'Opted out',
  out_of_office: 'Out of office', bounce: 'Bounced', referral: 'Referred you', other: 'Reply',
};

/** Cheap rule-based first pass; the worker asks Claude only when this returns 'other'. */
export function quickClassify(subject: string, text: string): ReplyClass {
  const s = `${subject}\n${text}`.toLowerCase();
  if (/mailer-daemon|delivery status notification|undeliverable|address not found|recipient address rejected/.test(s)) return 'bounce';
  if (/out of (the )?office|on (annual )?leave|automatic reply|auto-reply|away until|vacation/.test(s)) return 'out_of_office';
  if (/unsubscribe|remove me|stop emailing|don'?t (email|contact) me|take me off|opt.?out/.test(s)) return 'optout';
  if (/\b(not right now|not now|check back|reach out (again )?(in|next)|circle back|revisit (this )?(in|next)|next quarter|in (january|february|march|april|may|june|july|august|september|october|november|december)|after (the )?(holidays|new year))\b/.test(s) && !/\b(yes|sure|let'?s|happy to|book|call)\b/.test(s)) return 'later';
  const first = text.trim().split(/\n/)[0]?.toLowerCase().replace(/[^a-z ]/g, '').trim() ?? '';
  if (/^(no|nope|no thanks|not interested|not relevant|no thank you|pass)$/.test(first)) return 'not_interested';
  return 'other';
}

/** Outcomes that end the sequence and add the address to the workspace do-not-contact list. */
export const STOP_AND_DNC: ReplyClass[] = ['not_interested', 'optout', 'bounce'];
/** Opt-outs are also added to the global list, shared across all workspaces. */
export const GLOBAL_SUPPRESS: ReplyClass[] = ['optout'];

/** Where a recipient's work email came from, in plain words (unsubscribe page and "where did you get my email?" answers). */
export function sourceText(src: string | null | undefined) {
  const s = (src ?? '').toLowerCase();
  if (s === 'smtp' || s === 'pattern') return 'Your work email follows your company’s email format and was checked with your company’s own mail server. No email was sent to check it.';
  if (['prospeo', 'icypeas', 'leadmagic', 'findymail'].includes(s)) return `Your work email came from ${s[0].toUpperCase()}${s.slice(1)}, a business contact data provider.`;
  if (['manual', 'import', 'csv'].includes(s)) return 'Your work email was added by the sender.';
  return 'Your work email comes from public business sources.';
}

/** "Delete my data" (GDPR erasure). Checked before opt-out: erasure asks for more than "stop emailing". */
export const ERASE_REQUEST = /\b((delete|remove|erase|wipe) (all )?(of )?(my|our) (personal )?(data|details|info(rmation)?|records?)|right to (be forgotten|erasure)|(gdpr|data) (erasure|deletion) request)\b/i;
/** "Where did you get my email?" */
export const SOURCE_REQUEST = /\b(where (did|do) you (get|find|obtain|source)|how did you (get|find|obtain) (my|this|our)|who gave you (my|this|our)|where('s| is| was) (my|this) (email|address|data|contact) from)\b/i;
