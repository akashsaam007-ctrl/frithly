/** The pre-send check. Same rules as the demo; an email can only be approved when all pass. */
export interface CheckInput {
  subject: string;
  body: string;
  companyName: string;
  domain: string;
  contactRole?: string | null;
  signalLabel?: string | null;
  emailStatus: 'valid' | 'catch_all' | 'invalid' | 'unknown' | 'none';
  /** high sends; medium sends after the user approves (they see why); low never sends. Missing = found before confidence existed. */
  emailConfidence?: 'high' | 'medium' | 'low' | null;
  signature?: string | null;
  postalAddress?: string | null;
  optOutLine?: string | null;
  /** Word cap for non-exec contacts (industry default). */
  maxWords?: number;
  /** Follow-ups are judged as follow-ups: the thread already carries the signal, and a close-out needs no question. */
  stepKind?: 'first' | 'nudge' | 'angle' | 'close';
  /** Set by the founder in the admin app, no deploy needed. */
  rules?: EmailRules | null;
}

/** Extra banned words and word limits for first emails. Empty = the built-in rules only. */
export interface EmailRules { banned?: string[]; maxWords?: number; execMaxWords?: number }

const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Banned words or phrases found in the text, whole words only. */
export const bannedIn = (text: string, banned?: string[]) =>
  (banned ?? []).map((w) => w.trim()).filter(Boolean).filter((w) => new RegExp(`(^|[^\\p{L}])${esc(w)}($|[^\\p{L}])`, 'iu').test(text));

export interface CheckResult {
  id: string;
  pass: boolean;
  label: string;
  tip: string;
}

const BUZZ = /synergy|leverage|streamline|unlock|game[- ]changer|seamless|revolutioni[sz]e|cutting[- ]edge|world[- ]class|\belevate|supercharge|transform your/i;
/** Asking a stranger for a meeting before they've answered anything. */
const CALL_PUSH = /\b(\d{1,2}|fifteen|twenty|thirty)[- ]?min(ute)?s?\b[^.?]{0,20}\b(call|chat|demo|meeting)|discovery call|book (a|some) (call|demo|time|meeting)|grab (a|some) time|hop on a (quick )?call|my calendar|calendly\.com/i;
/** Fake warmth and the over-polished shapes generated copy falls into. */
const SLOP = /so impressed (by|with)|(loved|love) (seeing|reading|watching)|big fan of|congrat(s|ulations) on|really admire|most (teams|people|companies|leaders) think[^.?]{0,80}[.?] (in reality|but|the truth is|actually)|it'?s not (just )?(about )?[^.,;]{1,40}[,;] it'?s/i;
const BULLETS = /^\s*([-*•]|\d+[.)])\s+/m;
const AITELLS = /hope (this|you)[^.]*(finds|well)|i came across your|don'?t hesitate|kindly|moreover|furthermore|additionally|i hope you'?re/i;
/** An honest, hedged line about what the moment means: any of these ways in counts, so emails don't all lean on one word. */
const CAUSE = /\b(usually|often|tends? to|typically|most (teams|companies|people|leads)|can mean|likely|probably|the next (thing|step|headache|question)|the hard (bit|part)|the tricky (bit|part)|worth checking|starts? to creak|right after|when teams|teams (that|who|in)|the question (for|now))\b/i;
/** Chasing and guilt: the follow-ups that get ignored or reported. */
const CHASE = /did you (see|get|read) my (last|previous|earlier) (email|note|message)|just (bumping|checking in|following up)|bump(ing)? this( up)? to the top|circling back|guess you('re| are) (too )?busy|any (update|thoughts) on this\?/i;
const PITCH = /platform|ai[- ]powered|\bai\b|solution|leading provider|we help companies/i;

export const isExec = (role?: string | null) =>
  /ceo|founder|owner|chief|president|managing director|partner|principal/i.test(role ?? '');

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

const shortCo = (name: string) => name.replace(/\b(inc|llc|ltd|pvt|private|limited|gmbh|co|corp)\.?$/i, '').trim();

/** Strip greeting line and signature so only the message itself is judged. */
export function coreBody(body: string, signature?: string | null) {
  let b = body.trim();
  const sig = (signature ?? '').trim();
  if (sig && b.endsWith(sig)) b = b.slice(0, -sig.length).trim();
  return b
    .split('\n')
    .filter((x, i) => !(i === 0 && /^(hi|hello|dear|hey)?\s*[\w.]+,\s*$/i.test(x.trim())))
    .join('\n')
    .trim();
}

export function checkEmail(i: CheckInput): CheckResult[] {
  const b = coreBody(i.body, i.signature);
  const kind0 = i.stepKind ?? 'first';
  // Follow-ups are shorter than the first email; execs get less either way.
  const cap = kind0 === 'close' ? 45 : kind0 === 'nudge' ? 60 : kind0 === 'angle' ? (isExec(i.contactRole) ? 60 : 70) : isExec(i.contactRole) ? i.rules?.execMaxWords ?? 60 : i.rules?.maxWords ?? i.maxWords ?? 80;
  const banned = bannedIn(`${i.subject}\n${b}`, i.rules?.banned);
  const words = wordCount(b);
  const firstLine = (b.split(/\n+/)[0] ?? '').toLowerCase();
  const sigWords = (i.signalLabel ?? '').toLowerCase().split(/\W+/).filter((w) => w.length > 4);
  const specific =
    firstLine.includes(shortCo(i.companyName).toLowerCase()) ||
    firstLine.includes(i.domain.toLowerCase()) ||
    /\d/.test(firstLine) ||
    sigWords.some((w) => firstLine.includes(w));
  const q = (b.match(/\?/g) ?? []).length;
  const kind = kind0;
  const followUp = kind !== 'first';
  const subject = i.subject.trim();
  const sw = subject.split(/\s+/).filter(Boolean);

  return [
    { id: 'specific', pass: specific || followUp, label: 'Opens with something specific to them', tip: 'Start with their signal or something on their site, not with you.' },
    { id: 'cause', pass: followUp || CAUSE.test(b), label: 'Says what this likely means for them', tip: 'Add one honest line on what this moment probably means for them (“tends to”, “the next thing”, “the hard bit”).' },
    { id: 'length', pass: words <= cap, label: `Under ${cap} words (${words} now)`, tip: isExec(i.contactRole) ? 'Owners and execs: keep it under 60.' : 'Cut a sentence.' },
    { id: 'pitch', pass: !PITCH.test(b), label: 'No pitch words', tip: 'Drop "platform", "AI", "solution". Talk about their problem.' },
    { id: 'placeholders', pass: !/\[[^\]]*\]|\{\{/.test(b + subject), label: 'No placeholders left', tip: 'Replace every [bracket] with a real detail, or cut the line.' },
    { id: 'question', pass: kind === 'close' ? q <= 1 : q === 1, label: kind === 'close' ? 'At most one question' : 'One easy question', tip: q === 0 ? 'End with one yes/no question.' : 'Keep just one question.' },
    {
      id: 'subject',
      pass: sw.length >= 2 && sw.length <= 6 && subject === subject.toLowerCase() && !/^(re|fwd):/i.test(subject) && !/!/.test(subject),
      label: 'Subject: 2 to 6 lowercase words',
      tip: 'Name their thing, in lowercase. No "Re:".',
    },
    {
      id: 'human',
      pass: !/[—–]/.test(b) && !AITELLS.test(b) && !/!/.test(b) && !/\p{Extended_Pictographic}/u.test(b) && !CHASE.test(b) && !SLOP.test(b) && !BULLETS.test(b),
      label: 'Sounds like a person',
      tip: 'No dashes, flattery, “hope this finds you”, “just bumping this”, “most teams think… in reality”, bullet lists, exclamation marks or emojis. Read it out loud.',
    },
    { id: 'buzz', pass: !BUZZ.test(b) && !CALL_PUSH.test(b) && !/https?:\/\/|www\./i.test(b), label: 'No buzzwords, links or call requests', tip: 'Plain verbs, no links, and no “15-minute call” until they reply.' },
    ...(i.rules?.banned?.length ? [{ id: 'banned', pass: !banned.length, label: banned.length ? `No blocked words (${banned.join(', ')})` : 'No blocked words', tip: 'These words are on Frithly’s blocked list. Rephrase without them.' }] : []),
    {
      id: 'verified',
      pass: i.emailStatus === 'valid' && i.emailConfidence !== 'low',
      label: i.emailConfidence === 'medium' ? 'Verified email (check it’s theirs)' : 'Verified email',
      tip: i.emailConfidence === 'low'
        ? 'This address exists but may belong to someone else (for example a first-name address at a big company). Pick another person, or enter their email.'
        : 'Find a verified email before sending.',
    },
    {
      id: 'compliance',
      pass: !!(i.postalAddress?.trim() && i.optOutLine?.trim()),
      label: 'Postal address and opt-out line',
      tip: 'Anti-spam law needs your business address and an easy way to say no. Add both in Settings → Sending.',
    },
  ];
}

export const allPass = (r: CheckResult[]) => r.every((x) => x.pass);
