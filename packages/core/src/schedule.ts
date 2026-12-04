/** Mailbox sending caps and sending windows. */

/** Warm-up ramp for a new mailbox: day 1 = 10/day, rising to the cap (default 40) over ~3 weeks. */
export function dailyCap(warmupDay: number, cap = 40) {
  if (warmupDay < 1) return 0;
  return Math.min(cap, Math.round(10 + ((warmupDay - 1) * (cap - 10)) / 20));
}

/** While a domain isn't fully set up, the ramp stops here. */
export const UNAUTHENTICATED_CAP = 20;
/**
 * Today's limit for one mailbox: the warm-up ramp, held at 20 a day while the domain is missing SPF, DKIM or DMARC,
 * and 0 when it has neither SPF nor DKIM (Gmail and Yahoo reject that mail outright). A domain not checked yet follows the ramp.
 */
export function mailboxCap(warmupDay: number, cap: number, dns?: { spf: boolean; dkim: boolean; dmarc: boolean } | null) {
  const ramp = dailyCap(warmupDay, cap);
  if (!dns) return ramp;
  if (!dns.spf && !dns.dkim) return 0;
  return dns.spf && dns.dkim && dns.dmarc ? ramp : Math.min(ramp, UNAUTHENTICATED_CAP);
}

/** How many new companies the account can start today: total cap across mailboxes / 5 touches. */
export const startsPerDay = (totalCap: number) => Math.floor(totalCap / 5);

export interface Window {
  tz: string; // IANA, e.g. Asia/Kolkata
  days: number[]; // 1=Mon … 7=Sun
  startHour: number;
  endHour: number;
}

export const DEFAULT_WINDOW: Window = { tz: 'UTC', days: [1, 2, 3, 4, 5], startHour: 8, endHour: 17 };

function localParts(d: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
  const parts = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday) + 1;
  return { dow, hour: Number(parts.hour) };
}

export function inWindow(d: Date, w: Window) {
  const { dow, hour } = localParts(d, w.tz);
  return w.days.includes(dow) && hour >= w.startHour && hour < w.endHour;
}

/** Next time inside the window, scanning forward in 15-minute steps (max 8 days). */
export function nextInWindow(from: Date, w: Window): Date {
  let t = new Date(from);
  for (let i = 0; i < 8 * 24 * 4; i++) {
    if (inWindow(t, w)) return t;
    t = new Date(t.getTime() + 15 * 60_000);
  }
  return from;
}

/** Spread sends: 4–9 minutes apart per mailbox, randomised. */
export const sendGapMs = () => (4 + Math.random() * 5) * 60_000;

export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * The date an out-of-office reply says they're back, or null. Reads "back on 12 January", "returning Monday",
 * "out until Jan 12th", "until 2027-01-05". "Until" means away through that day, so back the day after.
 * shortcut: English only and day-month names; numeric dates like 12/01 are skipped (day/month order is ambiguous).
 */
export function oooReturnDate(text: string, now = new Date()): Date | null {
  const t = text.toLowerCase().replace(/\s+/g, ' ');
  const m = t.match(/\b(back|return(?:ing)?|in the office|in office|available)\b(?: to (?:the )?office)?(?: (?:on|from|by))?\s+(.{3,40})|\b(until|till|through|thru)\s+(.{3,40})/);
  if (!m) return null;
  const until = !!m[3];
  const s = (m[2] ?? m[4]).replace(/,/g, ' ');
  let d: Date | null = null;
  const iso = s.match(/\b(20\d\d)-(\d\d)-(\d\d)\b/);
  const dm = s.match(/\b(\d{1,2})(?:st|nd|rd|th)? (?:of )?([a-z]{3})[a-z]*\.?(?: (20\d\d))?/);
  const md = s.match(/\b([a-z]{3})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?\b(?: (20\d\d))?/);
  const wd = s.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  const at = (y: number, mo: number, day: number) => new Date(Date.UTC(y, mo, day, 9));
  if (iso) d = at(+iso[1], +iso[2] - 1, +iso[3]);
  else if (dm && MONTHS.includes(dm[2])) d = at(dm[3] ? +dm[3] : now.getUTCFullYear(), MONTHS.indexOf(dm[2]), +dm[1]);
  else if (md && MONTHS.includes(md[1])) d = at(md[3] ? +md[3] : now.getUTCFullYear(), MONTHS.indexOf(md[1]), +md[2]);
  else if (wd) {
    d = at(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    do d = new Date(d.getTime() + 864e5); while (d.getUTCDay() !== WEEKDAYS.indexOf(wd[1]));
  }
  if (!d || isNaN(d.getTime())) return null;
  // "Back on 3 January" written in December means next year.
  if (d.getTime() < now.getTime() - 864e5) d = new Date(Date.UTC(d.getUTCFullYear() + 1, d.getUTCMonth(), d.getUTCDate(), 9));
  if (until) d = new Date(d.getTime() + 864e5);
  // Anything more than 90 days out is more likely a misread than a holiday.
  return d.getTime() - now.getTime() > 90 * 864e5 ? null : d;
}

/** n working days (Mon–Fri) after d. */
export function addWorkdays(d: Date, n: number) {
  let r = new Date(d);
  while (n > 0) { r = new Date(r.getTime() + 864e5); if (r.getUTCDay() !== 0 && r.getUTCDay() !== 6) n--; }
  return r;
}
